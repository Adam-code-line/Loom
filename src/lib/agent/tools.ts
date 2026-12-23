import { z } from "zod";

import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { AGENT_WRITABLE_DOC_KINDS } from "@/lib/documents/taxonomy";
import { logEvent } from "@/lib/observability";
import { getAgentPrefs } from "@/lib/preferences/server";
import { findRelatedDocHits } from "@/lib/documents/related";
import { searchDocumentIds } from "@/lib/documents/search";
import type { AnyToolSpec, ToolSpec } from "@/lib/extensions/types";
import { INDEX_PAGE_TITLE } from "@/lib/wiki/index-tree";
import { structureNodeMap } from "@/lib/wiki/index-structure";
import { WIKI_STRUCTURE_PROPOSAL_LIMITS } from "@/lib/wiki/limits";
import { loadWikiStructure } from "@/lib/wiki/load-index-structure";
import { filterVisibleSourceIds } from "@/lib/wiki/sources";

import {
  MAX_EDIT_CONTENT,
  MAX_NEW_DOC_CONTENT,
  MAX_TAG_LENGTH,
  createAgentProposal,
  filterLinkSuggestions,
} from "./proposals";
import { applyMove, applyTagChange } from "./metadata-apply";
import { autoFinalizeReport } from "./finalize";
import { emptyFullReadBudget, planFullRead } from "./context";
import { FINISH_TOOL, TOOLS_BY_KIND, type TaskKind } from "./types";

/**
 * Agent 工具面（docs/05-对话与Agent/Agent编排方案.md §5.4，A0 读面 + A1 提案面）。
 *
 * 与聊天工具**刻意分开**：这里不入全局 Registry（否则 /api/chat 的
 * listTools() 会把 list_docs / finish_task 一起发给聊天模型，污染对话的
 * 工具面）。任务工具的可见性由 TOOLS_BY_KIND 的子集决定（方案 §六：
 * 工具子集隔离是防跑偏的关键），每次任务运行现场构造、天然绑定任务身份。
 *
 * 复用 runTool 的校验与自愈哲学（参数错 → 回传模型重试），见 runner.ts。
 * 硬规矩（与方案 §5.4 一致）：
 *   - 工具不接受 ownerId / 路径 / URL，归属只来自服务端会话（ctx 或闭包）；
 *   - 输出用 <<<DOC>>> 分隔符包装（提示词注入缓解的第二层）；
 *   - 写操作默认只能产生提案（A1 起）：propose_* 只写 AgentProposal，
 *     不碰任何文档；接受动作在 review.ts，由人逐个签收。
 *   - 例外（提案简化方案 §3，L0）：低风险元数据（标签追加 / 移动目录）在用户
 *     偏好 `autoApplyLowRisk` 开启时直接落库（`metadata-apply.ts`），不产提案；
 *     正文变更永远是提案，且标签只增不删。
 */

/** full 模式单次读取上限：长文分页，防止一次把预算烧在正文上。 */
export const MAX_READ_CHARS = 20_000;

/** 单次任务内的运行态：finish_task 把收尾信息写到这里，runner 据此终结任务。 */
export interface AgentRunState {
  finish?: { summary: string; proposalIds: string[] };
  /** 本次任务自动入库的固定报告（体检报告 / 简报）：结算与任务输出共用。 */
  deliverable?: { docId: string; title: string };
  /** 预算进入 wrap-up 收尾阶段（方案 §4.3）：工具层直接拒绝高消耗的 read_doc mode=full。 */
  wrapUp?: boolean;
  /** 全文读取账本（方案 §4.5 第一层）：同任务去重区间 + 篇数 / 字符配额。 */
  readBudget?: import("./context").FullReadBudget;
}

interface TaskRef {
  id: string;
  ownerId: string;
  kind: TaskKind;
}

/** 构造本次任务允许的工具表（名字 → spec）。未实现的 kind 直接抛错（runner 会转成失败终态）。 */
export function buildAgentTools(task: TaskRef, state: AgentRunState): Map<string, AnyToolSpec> {
  const allowed = TOOLS_BY_KIND[task.kind];
  if (!allowed) {
    throw new Error(`任务类型 ${task.kind} 还没有工具子集（kind_not_implemented）`);
  }
  const all: AnyToolSpec[] = [
    listDocsTool(task),
    readDocTool(task, state),
    searchDocsTool(task),
    getRelatedTool(task),
    proposeNewDocTool(task, state),
    proposeMergeTool(task),
    proposeTagsTool(task),
    proposeMoveTool(task),
    proposeEditTool(task),
    proposeLinksTool(task),
    proposeWikiStructureTool(task),
    finishTool(task, state),
  ];
  return new Map(all.filter((t) => allowed.includes(t.name)).map((t) => [t.name, t]));
}

/** 写提案的目标文档必须对本用户开放 edit 角色（方案 §九-2：写提案要求 edit）。 */
async function editVisibleDoc(
  ownerId: string,
  docId: string,
): Promise<{ id: string; title: string; content: string; updatedAt: Date } | null> {
  const visibility = await loadVisibility(ownerId);
  return prisma.document.findFirst({
    where: { AND: [{ id: docId }, docVisibleWhere(visibility, "edit")] },
    select: { id: true, title: true, content: true, updatedAt: true },
  });
}

/* ------------------------------ list_docs ------------------------------ */

function listDocsTool(task: TaskRef): ToolSpec<{ limit: number; inboxOnly?: boolean; folderId?: string }> {
  return {
    name: "list_docs",
    description:
      "浏览当前用户可见的文档清单（最近更新在前，最多 20 条）。用于先概览再决定精读哪篇；" +
      "返回 docId / 标题 / 日期 / 是否草稿。看全文再用 read_doc。",
    parameters: z.object({
      limit: z.number().int().min(1).max(20).default(10),
      inboxOnly: z.boolean().optional().describe("只看收件箱草稿"),
      folderId: z.string().max(64).optional().describe("限定文件夹 id"),
    }),
    execute: async (args, ctx) => {
      const ownerId = ctx?.ownerId ?? task.ownerId;
      const visibility = await loadVisibility(ownerId);
      const docs = await prisma.document.findMany({
        where: {
          AND: [
            docVisibleWhere(visibility, "view"),
            ...(args.inboxOnly ? [{ inbox: true }] : []),
            ...(args.folderId ? [{ folderId: args.folderId }] : []),
          ],
        },
        orderBy: { updatedAt: "desc" },
        take: args.limit,
        select: { id: true, title: true, inbox: true, updatedAt: true, docKind: true },
      });
      if (docs.length === 0) {
        return { text: "可见范围内没有符合条件的文档。如实说明即可，不要编造文档。" };
      }
      const lines = docs.map(
        (d) =>
          `${d.id} | ${d.title} | ${d.updatedAt.toISOString().slice(0, 10)} | ` +
          `${d.inbox ? "草稿" : "正式"}${d.docKind ? ` | ${d.docKind}` : ""}`,
      );
      return {
        text:
          `<<<DOCS>>>\n${lines.join("\n")}\n<<<END>>>\n` +
          `共 ${docs.length} 篇（按最近更新排序）。需要正文用 read_doc（mode=full）。`,
      };
    },
  };
}

/* ------------------------------ read_doc ------------------------------ */

/** 从 markdown 里提取标题结构（outline 模式；也是 verify 的纯函数入口）。 */
export function outlineOf(content: string): string {
  const lines = content.split("\n");
  const heads = lines
    .map((line, i) => ({ line: line.trim(), no: i + 1 }))
    .filter((h) => /^#{1,4}\s+/.test(h.line));
  if (heads.length === 0) {
    return "（没有标题结构：全文是一段连续内容，可用 mode=full 阅读）";
  }
  return heads.map((h) => `行 ${h.no}  ${h.line}`).join("\n");
}

function readDocTool(
  task: TaskRef,
  state: AgentRunState,
): ToolSpec<{ docId: string; mode: "outline" | "summary" | "full"; offset?: number }> {
  return {
    name: "read_doc",
    description:
      "读单篇文档：mode=outline 只看标题结构（最省 token），summary 看摘要与结构，" +
      `full 读正文（单次最多 ${MAX_READ_CHARS} 字符，可带 offset 续读）。只能读可见范围内的文档。`,
    parameters: z.object({
      docId: z.string().min(1).max(64),
      mode: z.enum(["outline", "summary", "full"]).default("summary"),
      offset: z.number().int().min(0).optional().describe("full 模式的起始字符偏移"),
    }),
    execute: async (args, ctx) => {
      if (args.mode === "full" && state.wrapUp) {
        return {
          text:
            "预算进入收尾阶段，已禁止再调用 read_doc mode=full。请基于已读内容立即产出报告或提案，" +
            "然后调用 finish_task。",
        };
      }
      const ownerId = ctx?.ownerId ?? task.ownerId;
      const visibility = await loadVisibility(ownerId);
      const doc = await prisma.document.findFirst({
        where: { AND: [{ id: args.docId }, docVisibleWhere(visibility, "view")] },
        select: { id: true, title: true, summary: true, content: true, inbox: true, updatedAt: true },
      });
      if (!doc) {
        return {
          text: `找不到文档或你没有权限：docId=${args.docId}。不要重复尝试同一个 id，用 list_docs 重新找。`,
        };
      }
      const head =
        `<<<DOC docId=${doc.id}>>>\n` +
        `标题：${doc.title}\n` +
        `更新：${doc.updatedAt.toISOString().slice(0, 10)}${doc.inbox ? "（草稿）" : ""}\n`;

      if (args.mode === "outline") {
        return { text: `${head}\n${outlineOf(doc.content)}\n<<<END>>>` };
      }
      if (args.mode === "summary") {
        return {
          text:
            `${head}\n摘要：${doc.summary || "（尚未生成摘要）"}\n\n结构：\n${outlineOf(doc.content)}\n` +
            `\n（要看正文用 mode=full）\n<<<END>>>`,
        };
      }
      const check = planFullRead({
        budget: state.readBudget ?? emptyFullReadBudget(),
        docId: doc.id,
        title: doc.title,
        contentLength: doc.content.length,
        offset: args.offset ?? 0,
        maxChars: MAX_READ_CHARS,
      });
      if (!check.ok) {
        return { text: check.text };
      }
      state.readBudget = check.next;
      const offset = check.offset;
      const body = doc.content.slice(offset, check.end);
      const rest = doc.content.length - offset - body.length;
      const tail = rest > 0 ? `\n…（已截断，剩余 ${rest} 字符，用 offset=${offset + body.length} 继续）` : "";
      return { text: `${head}\n${body}${tail}\n<<<END>>>` };
    },
  };
}

/* ------------------------------ search_docs / get_related（B0：检索能力） ------------------------------ */

/** 检索结果行的统一格式（与 list_docs 同一列口径，模型读起来一致）。 */
function docLine(d: {
  id: string;
  title: string;
  updatedAt: Date;
  inbox: boolean;
  docKind: string | null;
  summary?: string | null;
}): string {
  const summary = d.summary ? ` | ${d.summary.replace(/\s+/g, " ").slice(0, 100)}` : "";
  return (
    `${d.id} | ${d.title} | ${d.updatedAt.toISOString().slice(0, 10)} | ` +
    `${d.inbox ? "草稿" : "正式"}${d.docKind ? ` | ${d.docKind}` : ""}${summary}`
  );
}

function searchDocsTool(
  task: TaskRef,
): ToolSpec<{ query: string; limit: number; inboxOnly?: boolean }> {
  return {
    name: "search_docs",
    description:
      "按语义检索当前用户可见的文档（关键词 + 向量混合检索），返回最相关的若干篇。" +
      "用于找同主题内容、确认某主题是否已有文档——比 list_docs 翻文档列表更准。看全文再用 read_doc。",
    parameters: z.object({
      query: z.string().trim().min(1).max(200).describe("检索词或一句话描述"),
      limit: z.number().int().min(1).max(10).default(5),
      inboxOnly: z.boolean().optional().describe("只看收件箱草稿"),
    }),
    execute: async (args, ctx) => {
      const ownerId = ctx?.ownerId ?? task.ownerId;
      const visibility = await loadVisibility(ownerId);
      const result = await searchDocumentIds(
        args.query,
        { visibility, ...(args.inboxOnly ? { inbox: true } : {}) },
        { skip: 0, take: args.limit, sort: "relevance" },
      );
      if (result.ids.length === 0) {
        return {
          text: `检索「${args.query}」没有命中（或查询词太短、作用域内没有）。换关键词，或用 list_docs 浏览。不要编造检索结果。`,
        };
      }
      const rows = await prisma.document.findMany({
        where: { id: { in: result.ids } },
        select: {
          id: true,
          title: true,
          summary: true,
          inbox: true,
          docKind: true,
          updatedAt: true,
        },
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      const lines = result.ids
        .map((id) => byId.get(id))
        .filter((row): row is NonNullable<typeof row> => Boolean(row))
        .map((row) => docLine(row));
      if (lines.length === 0) return { text: "检索命中的文档已不可见，换关键词再试。" };
      return {
        text:
          `<<<DOCS>>>\n${lines.join("\n")}\n<<<END>>>\n` +
          `检索「${args.query}」命中 ${lines.length} 篇（相关度优先）。需要正文用 read_doc。`,
      };
    },
  };
}

function getRelatedTool(task: TaskRef): ToolSpec<{ docId: string; limit: number }> {
  return {
    name: "get_related",
    description:
      "查看某篇文档的相关文档（按代表向量相似度排序）。用于补双链、找同主题素材；" +
      "只返回可见范围内的正式文档（草稿不参与推荐）。",
    parameters: z.object({
      docId: z.string().min(1).max(64).describe("目标文档 id（真实出现过的）"),
      limit: z.number().int().min(1).max(10).default(5),
    }),
    execute: async (args, ctx) => {
      const ownerId = ctx?.ownerId ?? task.ownerId;
      const { target, hit } = await findRelatedDocHits(ownerId, args.docId, args.limit);
      if (!target) {
        return {
          text: `找不到文档或你没有权限：docId=${args.docId}。不要重复尝试同一个 id，用 list_docs / search_docs 重新找。`,
        };
      }
      if (target.inbox) {
        return {
          text: `《${target.title}》还是草稿，草稿不参与相关文档推荐；转正后再看。不要编造相关文档。`,
        };
      }
      if (hit.length === 0) {
        return {
          text: `《${target.title}》暂时没有相关文档（可能尚未建立语义向量，或库内没有相近内容）。不要编造相关文档。`,
        };
      }
      const rows = await prisma.document.findMany({
        where: { id: { in: hit.map((h) => h.id) } },
        select: {
          id: true,
          title: true,
          summary: true,
          inbox: true,
          docKind: true,
          updatedAt: true,
        },
      });
      const byId = new Map(rows.map((row) => [row.id, row]));
      const lines = hit
        .map((h) => byId.get(h.id))
        .filter((row): row is NonNullable<typeof row> => Boolean(row))
        .map((row) => docLine(row));
      if (lines.length === 0) return { text: "相关文档已不可见，换一篇再看。" };
      return {
        text:
          `<<<DOCS>>>\n${lines.join("\n")}\n<<<END>>>\n` +
          `《${target.title}》的相关文档 ${lines.length} 篇（相似度优先）。`,
      };
    },
  };
}

/* ------------------------------ propose_*（只写提案） ------------------------------ */

/**
 * propose_new_doc：新建一篇正式文档的建议。
 * 接受时走 review.ts 的 createDoc 路径（拍板 ②：审阅即转正，inbox=false）。
 */
function proposeNewDocTool(
  task: TaskRef,
  state: AgentRunState,
): ToolSpec<{
  title: string;
  content: string;
  tags: string[];
  docKind?: (typeof AGENT_WRITABLE_DOC_KINDS)[number];
  sourceDocIds: string[];
  rationale: string;
}> {
  return {
    name: "propose_new_doc",
    description:
      "建议新建一篇文档（用户签收后才真正创建；daily_brief / lint_audit 的固定报告产物按设置自动入库，无需签收）。" +
      "用于把多篇零散草稿归并成一篇有价值的新文档，或把口述结论整理成文。" +
      "content 是完整 markdown；sourceDocIds 填内容引用的真实 docId。",
    parameters: z.object({
      title: z.string().trim().min(1).max(60).describe("文档标题"),
      content: z.string().min(1).max(MAX_NEW_DOC_CONTENT).describe("完整 markdown 正文"),
      tags: z
        .array(z.string().trim().min(1).max(MAX_TAG_LENGTH))
        .max(10)
        .default([])
        .describe("建议标签（小写短词）"),
      docKind: z
        .enum(AGENT_WRITABLE_DOC_KINDS)
        .optional()
        .describe(
          "类型（可选）：note / plan / analysis / reference / session / brief（简报）/ synthesis（主题页）",
        ),
      sourceDocIds: z
        .array(z.string().max(64))
        .max(20)
        .default([])
        .describe("引用的源文档 id（真实出现过的）"),
      rationale: z.string().trim().min(1).max(300).describe("为什么提这个建议（一句话）"),
    }),
    execute: async (args) => {
      // 引用的源文档先过一遍可见性：编造的 id 不进 payload（体检会误报"引用失效"）。
      const sourceIds = await filterVisibleSourceIds(task.ownerId, args.sourceDocIds);
      const filed = await autoFinalizeReport({
        ownerId: task.ownerId,
        taskId: task.id,
        taskKind: task.kind,
        source: "tool",
        draft: {
          title: args.title,
          content: args.content,
          tags: args.tags,
          docKind: args.docKind ?? "",
          sourceDocIds: sourceIds,
        },
      });
      if (filed.status === "created") {
        state.deliverable = { docId: filed.docId, title: args.title };
        return {
          text:
            `已自动入库为正式文档《${args.title}》（${filed.docId}），无需签收；` +
            "不要把它写进 finish_task 的 proposalIds。",
          meta: {
            autoFiled: true,
            kind: "new_doc",
            docKind: args.docKind,
            docId: filed.docId,
          },
        };
      }
      const proposal = await createAgentProposal({
        taskId: task.id,
        ownerId: task.ownerId,
        kind: "new_doc",
        payload: {
          title: args.title,
          content: args.content,
          tags: args.tags,
          docKind: args.docKind,
          sourceDocIds: sourceIds,
        },
        rationale: args.rationale,
      });
      return {
        text:
          `已创建提案 ${proposal.id}（新建文档《${args.title}》）。` +
          "用户签收后才会落库；finish_task 的 proposalIds 里要包含这个 id。",
        meta: { proposalId: proposal.id, kind: "new_doc" },
      };
    },
  };
}

/**
 * propose_merge：把多篇重复 / 相似的草稿合并成一篇新文档（B3）。
 *
 * 与 propose_new_doc 的差别：sourceDocIds 必填且 ≥2，语义是"这一篇是归并来的"。
 * 只允许合并**有写权限**的真实文档——编造的 id 一律拒绝，避免产出脏提案。
 * 归并不删除来源（红线：Agent 不直接动定稿），来源的归档由人决定。
 */
function proposeMergeTool(task: TaskRef): ToolSpec<{
  title: string;
  content: string;
  tags: string[];
  docKind?: (typeof AGENT_WRITABLE_DOC_KINDS)[number];
  sourceDocIds: string[];
  rationale: string;
}> {
  return {
    name: "propose_merge",
    description:
      "把多篇重复 / 高度相似的文档合并成一篇新文档（用户签收后才创建）。" +
      "只在内容确实高度重叠时使用；sourceDocIds 至少 2 篇，必须是真实存在且你有写权限的文档。" +
      "归并不删除来源，只新建一个更好的合并版本。",
    parameters: z.object({
      title: z.string().trim().min(1).max(60).describe("合并后的文档标题"),
      content: z.string().min(1).max(MAX_NEW_DOC_CONTENT).describe("合并后的完整 markdown 正文"),
      tags: z
        .array(z.string().trim().min(1).max(MAX_TAG_LENGTH))
        .max(10)
        .default([])
        .describe("建议标签（小写短词）"),
      docKind: z.enum(AGENT_WRITABLE_DOC_KINDS).optional().describe("类型（可选）"),
      sourceDocIds: z
        .array(z.string().max(64))
        .min(2)
        .max(20)
        .describe("被合并的来源文档 id（真实、可写）"),
      rationale: z.string().trim().min(1).max(300).describe("为什么归并（一句话）"),
    }),
    execute: async (args) => {
      const sourceIds = [...new Set(args.sourceDocIds)];
      if (sourceIds.length < 2) {
        return { text: "合并至少需要 2 篇不同的来源文档。请先确认重复内容，再调用本工具。" };
      }
      const visibility = await loadVisibility(task.ownerId);
      const writable = await prisma.document.findMany({
        where: { AND: [{ id: { in: sourceIds } }, docVisibleWhere(visibility, "edit")] },
        select: { id: true, title: true },
      });
      const writableSet = new Set(writable.map((d) => d.id));
      const available = sourceIds.filter((id) => writableSet.has(id));
      if (available.length < 2) {
        return {
          text:
            "来源文档不足 2 篇可写（有些不存在或你没有写权限）。不要合并它们，" +
            "把情况写进总结即可。",
        };
      }
      const proposal = await createAgentProposal({
        taskId: task.id,
        ownerId: task.ownerId,
        kind: "merge",
        payload: {
          title: args.title,
          content: args.content,
          tags: args.tags,
          docKind: args.docKind,
          sourceDocIds: available,
        },
        rationale: args.rationale,
      });
      return {
        text:
          `已创建合并提案 ${proposal.id}（合并 ${available.length} 篇 → 《${args.title}》）。` +
          "用户签收后才会创建新文档；来源文档不会被删除。finish_task 的 proposalIds 要包含它。",
        meta: { proposalId: proposal.id, kind: "merge" },
      };
    },
  };
}

/** propose_tags：给目标文档追加人工标签（低风险；只加不删，自动生效开启时直接落库）。 */
function proposeTagsTool(task: TaskRef): ToolSpec<{
  docId: string;
  add: string[];
  rationale: string;
}> {
  return {
    name: "propose_tags",
    description:
      "建议给一篇文档追加标签（低风险：签收后落库；用户开低风险自动生效时直接加上）。" +
      "只加不删——标签删除只由用户手动做，觉得某个标签不合适就在 rationale 里说明。" +
      "标签用小写短词；add 至少填一个，仍要给 rationale 说明理由。",
    parameters: z.object({
      docId: z.string().min(1).max(64).describe("目标文档 id（真实出现过的）"),
      add: z
        .array(z.string().trim().min(1).max(MAX_TAG_LENGTH))
        .max(10)
        .default([])
        .describe("要添加的标签"),
      rationale: z.string().trim().min(1).max(300).describe("为什么提这个建议（一句话）"),
    }),
    execute: async (args) => {
      if (args.add.length === 0) {
        return { text: "add 是空的——没有要加的标签就不该调用 propose_tags。" };
      }
      const prefs = await getAgentPrefs(task.ownerId);
      if (prefs.autoApplyLowRisk) {
        const outcome = await applyTagChange({
          ownerId: task.ownerId,
          docId: args.docId,
          add: args.add,
          mode: "auto",
        });
        if (outcome.status === "applied") {
          logEvent("agent.proposal.auto_applied", {
            kind: "tag_suggestions",
            docId: outcome.docId,
            added: outcome.added.length,
          });
          return {
            text:
              `已直接为文档 ${outcome.docId} 追加 ${outcome.added.length} 个标签（低风险自动生效，无需签收）。` +
              "不要把它写进 finish_task 的 proposalIds。",
            meta: {
              autoApplied: true,
              kind: "tag_suggestions",
              docId: outcome.docId,
              added: outcome.added.length,
            },
          };
        }
        if (outcome.status === "doc_missing") {
          return {
            text: `找不到文档或你没有写权限：docId=${args.docId}。不要重复尝试同一个 id，用 list_docs 重新找。`,
          };
        }
        if (outcome.status === "no_change") {
          return {
            text: "这些标签已在文档上或已被用户拒绝，无需再提，也不要写进 proposalIds。",
            meta: { autoApplied: false, kind: "tag_suggestions", docId: outcome.docId },
          };
        }
        // conflict（并发改了标签）：降级成提案让用户签收。
      }
      const doc = await editVisibleDoc(task.ownerId, args.docId);
      if (!doc) {
        return {
          text: `找不到文档或你没有写权限：docId=${args.docId}。不要重复尝试同一个 id，用 list_docs 重新找。`,
        };
      }
      const proposal = await createAgentProposal({
        taskId: task.id,
        ownerId: task.ownerId,
        kind: "tag_suggestions",
        targetDocId: doc.id,
        payload: { add: args.add, remove: [] },
        rationale: args.rationale,
      });
      return {
        text:
          `已创建提案 ${proposal.id}（《${doc.title}》+${args.add.length} 个标签）。` +
          "finish_task 的 proposalIds 里要包含这个 id。",
        meta: { proposalId: proposal.id, kind: "tag_suggestions" },
      };
    },
  };
}

/** propose_move：建议把目标文档移动到一个目录（低风险；自动生效开启时直接落库）。 */
function proposeMoveTool(task: TaskRef): ToolSpec<{
  docId: string;
  folderId: string | null;
  rationale: string;
}> {
  return {
    name: "propose_move",
    description:
      "建议把一篇文档移动到某个文件夹（低风险：签收后落库；用户开低风险自动生效时直接移动）。" +
      "folderId 只能从任务提示的【可选文件夹】清单里选；移回顶层传 null。",
    parameters: z.object({
      docId: z.string().min(1).max(64).describe("目标文档 id（真实出现过的）"),
      folderId: z
        .string()
        .max(64)
        .nullable()
        .describe("目标文件夹 id（清单里的）；移回顶层传 null"),
      rationale: z.string().trim().min(1).max(300).describe("为什么提这个建议（一句话）"),
    }),
    execute: async (args) => {
      const prefs = await getAgentPrefs(task.ownerId);
      if (prefs.autoApplyLowRisk) {
        const outcome = await applyMove({
          ownerId: task.ownerId,
          docId: args.docId,
          folderId: args.folderId,
        });
        if (outcome.status === "applied") {
          logEvent("agent.proposal.auto_applied", {
            kind: "move",
            docId: outcome.docId,
            hasFolder: args.folderId !== null,
          });
          return {
            text:
              `已直接把文档 ${outcome.docId} 移动到${args.folderId ? "目标文件夹" : "顶层"}` +
              "（低风险自动生效，无需签收）。不要把它写进 finish_task 的 proposalIds。",
            meta: { autoApplied: true, kind: "move", docId: outcome.docId },
          };
        }
        if (outcome.status === "doc_missing") {
          return {
            text: `找不到文档或你没有写权限：docId=${args.docId}。不要重复尝试同一个 id，用 list_docs 重新找。`,
          };
        }
        if (outcome.status === "folder_missing") {
          return {
            text:
              `文件夹不存在：folderId=${args.folderId}。只能从任务提示的【可选文件夹】里选；` +
              "没有合适的文件夹就不提移动，或传 null 表示移回顶层。",
          };
        }
        // conflict（自动路径基本不会走到）：降级成提案让用户签收。
      }
      const doc = await editVisibleDoc(task.ownerId, args.docId);
      if (!doc) {
        return {
          text: `找不到文档或你没有写权限：docId=${args.docId}。不要重复尝试同一个 id，用 list_docs 重新找。`,
        };
      }
      if (args.folderId) {
        const folder = await prisma.folder.findFirst({
          where: { id: args.folderId, ownerId: task.ownerId },
          select: { id: true },
        });
        if (!folder) {
          return {
            text:
              `文件夹不存在：folderId=${args.folderId}。只能从任务提示的【可选文件夹】里选；` +
              "没有合适的文件夹就不提移动，或传 null 表示移回顶层。",
          };
        }
      }
      const proposal = await createAgentProposal({
        taskId: task.id,
        ownerId: task.ownerId,
        kind: "move",
        targetDocId: doc.id,
        payload: { folderId: args.folderId },
        rationale: args.rationale,
      });
      return {
        text:
          `已创建提案 ${proposal.id}（移动《${doc.title}》）。` +
          "finish_task 的 proposalIds 里要包含这个 id。",
        meta: { proposalId: proposal.id, kind: "move" },
      };
    },
  };
}

/* ------------------------------ propose_edit / propose_links（A2） ------------------------------ */

/**
 * propose_edit：整篇改写建议（用户签收后才生效）。
 * baseUpdatedAt 由服务端在建提案时从当前行读取（AgentProposal.baseUpdatedAt），
 * 签收时比对——文档被别处改过 → 提案自动 stale（与 PATCH 409 同语义）。
 */
function proposeEditTool(task: TaskRef): ToolSpec<{
  docId: string;
  title?: string;
  newContent: string;
  sourceDocIds?: string[];
  rationale: string;
}> {
  return {
    name: "propose_edit",
    description:
      "建议整篇改写一篇文档（用户签收后才生效，签收时会校验文档没有被别处改过）。" +
      "newContent 必须是**完整正文**（不是片段）——先用 read_doc mode=full 拿到全文再改。" +
      "title 可选：只改正文就不传。改完正文记得保留原有 [[双链]] 与块围栏。" +
      "并入主题页（docKind=synthesis）时，sourceDocIds 必须列出本次新引用的文档 id（只增不减，不要删原有来源）。",
    parameters: z.object({
      docId: z.string().min(1).max(64).describe("目标文档 id（真实出现过的）"),
      title: z.string().trim().min(1).max(120).optional().describe("可选：同时修改标题"),
      newContent: z
        .string()
        .min(1)
        .max(MAX_EDIT_CONTENT)
        .describe("改写后的完整 markdown 正文"),
      sourceDocIds: z
        .array(z.string().max(64))
        .max(20)
        .optional()
        .describe("并入主题页时本次新增引用的文档 id（真实、可见；只增不减）"),
      rationale: z.string().trim().min(1).max(300).describe("为什么提这个修改（一句话）"),
    }),
    execute: async (args) => {
      const doc = await editVisibleDoc(task.ownerId, args.docId);
      if (!doc) {
        return {
          text: `找不到文档或你没有写权限：docId=${args.docId}。不要重复尝试同一个 id，用 list_docs 重新找。`,
        };
      }
      const sameContent = args.newContent === doc.content;
      const sameTitle = !args.title || args.title === doc.title;
      if (sameContent && sameTitle) {
        return {
          text: "改写内容与当前正文完全相同——没有可改的就不该调用 propose_edit。换别的修复方式，或只写进总结。",
        };
      }
      // 新增来源先过一遍可见性：编造的 id 不进 payload（签收侧还会再校准一次）。
      const sourceDocIds =
        args.sourceDocIds && args.sourceDocIds.length > 0
          ? await filterVisibleSourceIds(task.ownerId, args.sourceDocIds)
          : undefined;
      const proposal = await createAgentProposal({
        taskId: task.id,
        ownerId: task.ownerId,
        kind: "edit_doc",
        targetDocId: doc.id,
        baseUpdatedAt: doc.updatedAt.getTime(),
        payload: { title: args.title, newContent: args.newContent, sourceDocIds },
        rationale: args.rationale,
      });
      return {
        text:
          `已创建提案 ${proposal.id}（改写《${doc.title}》，基于 ${doc.updatedAt.toISOString()} 的版本）。` +
          "用户签收前文档不会变；finish_task 的 proposalIds 里要包含这个 id。",
        meta: { proposalId: proposal.id, kind: "edit_doc" },
      };
    },
  };
}

/**
 * propose_links：在「## 相关主题」段补 [[双链]]。
 * 只做加法（接受时不删既有内容）；正文已有的链接在工具与签收两侧都会跳过。
 */
function proposeLinksTool(task: TaskRef): ToolSpec<{
  docId: string;
  links: Array<{ targetTitle: string; reason: string }>;
  rationale: string;
}> {
  return {
    name: "propose_links",
    description:
      "建议在文档末尾的「## 相关主题」段落里补充 [[双链]]（用户签收后追加，不会删除既有内容）。" +
      "targetTitle 必须与**当前可见文档的标题原文**一致（用 list_docs 里的标题），reason 一句话说明为什么相关；" +
      "不存在的标题会被丢弃，正文里已经链接过的会被自动跳过。",
    parameters: z.object({
      docId: z.string().min(1).max(64).describe("目标文档 id（真实出现过的）"),
      links: z
        .array(
          z.object({
            targetTitle: z.string().trim().min(1).max(60).describe("被链接文档的标题原文"),
            reason: z.string().trim().max(120).default("").describe("为什么相关（一句话，可空）"),
          }),
        )
        .min(1)
        .max(8),
      rationale: z.string().trim().min(1).max(300).describe("为什么提这个建议（一句话）"),
    }),
    execute: async (args) => {
      const doc = await editVisibleDoc(task.ownerId, args.docId);
      if (!doc) {
        return {
          text: `找不到文档或你没有写权限：docId=${args.docId}。不要重复尝试同一个 id，用 list_docs 重新找。`,
        };
      }
      const visibility = await loadVisibility(task.ownerId);
      const candidateTitles = [
        ...new Set(
          args.links
            .map((link) => link.targetTitle.replace(/\s+/g, " ").trim())
            .filter((title) => title && title !== doc.title),
        ),
      ];
      const visibleRows =
        candidateTitles.length > 0
          ? await prisma.document.findMany({
              where: {
                AND: [
                  docVisibleWhere(visibility, "view"),
                  { title: { in: candidateTitles } },
                ],
              },
              select: { title: true },
            })
          : [];
      const visibleTitles = new Set(visibleRows.map((row) => row.title));
      const { fresh, missing } = filterLinkSuggestions(doc, args.links, visibleTitles);
      if (fresh.length === 0) {
        return {
          text:
            (missing.length > 0
              ? `这些标题找不到可见文档：${missing.join("、")}。`
              : "这些链接要么就是文档自己，要么正文里已经链过了——没有可补的就不该调用 propose_links。") +
            "换别的可见文档（用真实标题原文），或只写进总结。",
        };
      }
      const proposal = await createAgentProposal({
        taskId: task.id,
        ownerId: task.ownerId,
        kind: "link_suggestions",
        targetDocId: doc.id,
        payload: { links: fresh },
        rationale: args.rationale,
      });
      const missingNote =
        missing.length > 0 ? `；已丢弃找不到可见文档的标题：${missing.join("、")}` : "";
      return {
        text:
          `已创建提案 ${proposal.id}（给《${doc.title}》补 ${fresh.length} 个相关主题链接${missingNote}）。` +
          "finish_task 的 proposalIds 里要包含这个 id。",
        meta: { proposalId: proposal.id, kind: "link_suggestions" },
      };
    },
  };
}

/* ------------------------------ propose_wiki_structure（P3） ------------------------------ */

/**
 * propose_wiki_structure：一次可整批签收的索引结构调整。
 *
 * 工具侧只校验「id 真实存在 + 父级是索引 + 动作确实有变化」；
 * 类型 / 草稿 / 环 / locked 的判定统一交给签收侧的 `applyNavigationPlan`
 * （与手动拖拽同一套校验），这里不复制第二套规则。
 */
function proposeWikiStructureTool(task: TaskRef): ToolSpec<{
  moves: Array<{ documentId: string; parentId: string | null; position?: number }>;
  creates: Array<{ title: string; parentId: string | null }>;
  rationale: string;
}> {
  return {
    name: "propose_wiki_structure",
    description:
      "提议一次索引结构调整（移动主题 / 索引到别的索引下、新建少量索引）。" +
      "整条提案由用户一次性签收后才落库。documentId 与 parentId 只能用【索引结构素材】里" +
      "真实出现过的 id；父级必须是索引（放进根传 null）。locked 节点会被跳过。",
    parameters: z.object({
      moves: z
        .array(
          z.object({
            documentId: z.string().min(1).max(64).describe("要移动的节点 id（索引或主题）"),
            parentId: z.string().max(64).nullable().describe("目标索引 id；放到根传 null"),
            position: z
              .number()
              .int()
              .min(0)
              .max(9999)
              .optional()
              .describe("可选：目标位置（省略则追加到同级末尾）"),
          }),
        )
        .max(WIKI_STRUCTURE_PROPOSAL_LIMITS.maxMoves)
        .default([]),
      creates: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(60).describe("新索引标题"),
            parentId: z.string().max(64).nullable().describe("挂在哪个索引下；根传 null"),
          }),
        )
        .max(WIKI_STRUCTURE_PROPOSAL_LIMITS.maxCreates)
        .default([]),
      rationale: z.string().trim().min(1).max(300).describe("一句话说明这次调整的思路"),
    }),
    execute: async (args) => {
      if (args.moves.length === 0 && args.creates.length === 0) {
        return {
          text: "moves 与 creates 都是空的——没有可调整的就不该调用 propose_wiki_structure。",
        };
      }
      const { view } = await loadWikiStructure(task.ownerId);
      const nodeMap = structureNodeMap(view);
      const indexIds = new Set(view.indexOptions.map((option) => option.id));
      const unknown: string[] = [];
      const notes: string[] = [];

      const moves: Array<{ documentId: string; parentId: string | null; position?: number }> = [];
      const seenDocs = new Set<string>();
      for (const move of args.moves) {
        const node = nodeMap.get(move.documentId);
        if (!node) {
          unknown.push(move.documentId);
          continue;
        }
        if (move.parentId !== null && !indexIds.has(move.parentId)) {
          unknown.push(move.parentId);
          continue;
        }
        if (move.documentId === move.parentId) {
          notes.push(`《${node.title}》不能移动到自身下`);
          continue;
        }
        if (node.locked) {
          notes.push(`《${node.title}》已锁定`);
          continue;
        }
        if (seenDocs.has(move.documentId)) continue;
        const unchanged =
          node.placed &&
          node.parentId === move.parentId &&
          (move.position === undefined || move.position === node.position);
        if (unchanged) continue;
        seenDocs.add(move.documentId);
        moves.push({
          documentId: move.documentId,
          parentId: move.parentId,
          ...(move.position !== undefined ? { position: move.position } : {}),
        });
      }

      const creates: Array<{ title: string; parentId: string | null }> = [];
      const seenTitles = new Set<string>();
      for (const create of args.creates) {
        const title = create.title.trim();
        if (!title || title === INDEX_PAGE_TITLE) {
          notes.push(`标题「${create.title}」不可用`);
          continue;
        }
        if (create.parentId !== null && !indexIds.has(create.parentId)) {
          unknown.push(create.parentId);
          continue;
        }
        const key = title.toLowerCase();
        if (seenTitles.has(key)) continue;
        seenTitles.add(key);
        creates.push({ title, parentId: create.parentId });
      }

      if (unknown.length > 0) {
        return {
          text:
            `这些 id 不在当前索引树里：${[...new Set(unknown)].join("、")}。` +
            "只能用【索引结构素材】里真实出现过的 id；不要重复尝试同一个 id。",
        };
      }
      if (moves.length === 0 && creates.length === 0) {
        return {
          text:
            `没有可应用的结构调整${notes.length > 0 ? `（${notes.join("；")}）` : ""}。` +
            "不要硬凑提案——把观察写进 finish_task 的 summary。",
        };
      }

      const proposal = await createAgentProposal({
        taskId: task.id,
        ownerId: task.ownerId,
        kind: "wiki_structure",
        payload: { summary: args.rationale, moves, creates },
        rationale: args.rationale,
      });
      const skippedNote = notes.length > 0 ? `；已跳过：${notes.join("；")}` : "";
      return {
        text:
          `已创建结构调整提案 ${proposal.id}（移动 ${moves.length} 个、新建 ${creates.length} 个索引${skippedNote}）。` +
          "用户签收后才落库；finish_task 的 proposalIds 里要包含这个 id。",
        meta: { proposalId: proposal.id, kind: "wiki_structure" },
      };
    },
  };
}

/* ------------------------------ finish_task ------------------------------ */

function finishTool(
  task: TaskRef,
  state: AgentRunState,
): ToolSpec<{ summary: string; proposalIds: string[] }> {
  return {
    name: FINISH_TOOL,
    description:
      "任务收尾（必须调用）：summary 用一两句话说明你做了什么。proposalIds 只能填" +
      "本次任务真实创建过的提案 id；没有创建提案就传空数组。",
    parameters: z.object({
      summary: z.string().min(1).max(500),
      proposalIds: z.array(z.string().max(64)).max(50).default([]),
    }),
    execute: async (args) => {
      if (state.finish) {
        return { text: "任务已经收尾过了，不要再调用任何工具。" };
      }
      // 提案 id 必须属于本任务：编造的 id 在这里被拦下，模型有机会自愈。
      if (args.proposalIds.length > 0) {
        const owned = await prisma.agentProposal.findMany({
          where: { id: { in: args.proposalIds }, taskId: task.id },
          select: { id: true },
        });
        const known = new Set(owned.map((p) => p.id));
        const missing = args.proposalIds.filter((id) => !known.has(id));
        if (missing.length > 0) {
          return {
            text:
              `这些 proposalIds 不属于本任务：${missing.join("、")}。` +
              "不要编造提案 id——本次没有创建过提案就传空数组 []，然后重新调用 finish_task。",
          };
        }
      }
      state.finish = { summary: args.summary.trim(), proposalIds: args.proposalIds };
      return { text: "任务已收尾，可以结束。" };
    },
  };
}
