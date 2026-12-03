import { z } from "zod";

import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import type { AnyToolSpec, ToolSpec } from "@/lib/extensions/types";

import { FINISH_TOOL, TOOLS_BY_KIND, type TaskKind } from "./types";

/**
 * Agent 工具面（docs/Agent编排方案.md §5.4，A0）。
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
 *   - 写操作只能产生提案（A1 起），A0 的写面为零。
 */

/** full 模式单次读取上限：长文分页，防止一次把预算烧在正文上。 */
export const MAX_READ_CHARS = 20_000;

/** 单次任务内的运行态：finish_task 把收尾信息写到这里，runner 据此终结任务。 */
export interface AgentRunState {
  finish?: { summary: string; proposalIds: string[] };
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
  const all: AnyToolSpec[] = [listDocsTool(task), readDocTool(task), finishTool(task, state)];
  return new Map(all.filter((t) => allowed.includes(t.name)).map((t) => [t.name, t]));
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
      folderId: z.string().max(64).optional().describe("限定目录 id"),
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
      const offset = args.offset ?? 0;
      const body = doc.content.slice(offset, offset + MAX_READ_CHARS);
      const rest = doc.content.length - offset - body.length;
      const tail = rest > 0 ? `\n…（已截断，剩余 ${rest} 字符，用 offset=${offset + body.length} 继续）` : "";
      return { text: `${head}\n${body}${tail}\n<<<END>>>` };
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
