import { z } from "zod";

import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { MAX_READ_CHARS, outlineOf } from "@/lib/documents/read";
import { findRelatedDocHits } from "@/lib/documents/related";
import { searchDocumentIds } from "@/lib/retrieval";
import type { ToolSpec } from "@/lib/extensions/types";

import { planFullRead } from "../context";
import { scopeFilters, scopeSearchFilters } from "../scope";
import type { ReadPolicy, RunLedger, ToolTask } from "../run-context";

/**
 * Agent 读面工具：list_docs / read_doc / search_docs / get_related。
 *
 * read_doc 只通过 `ReadPolicy.canFullRead()` 感知收尾阶段、通过 `RunLedger.readBudget`
 * 记账（不再直接读预算开关字段），与 run-policy 解耦。
 *
 * 作用域（批 5 A8）：四个读工具都在**执行层**叠加 `task.scope` 的过滤条件，
 * 与 precompute 的取数口径同源（`scopeFilters` / `scopeSearchFilters`）——
 * 任务要求「只看某个目录 / 标签 / 草稿」时，模型即使点名越界 docId 也读不到。
 */

/** 本次任务的作用域 where 片段（空数组 = 不收窄）。 */
function taskScopeWhere(task: ToolTask) {
  return scopeFilters(task.scope ?? {});
}

/* ------------------------------ list_docs ------------------------------ */

export function listDocsTool(
  task: ToolTask,
): ToolSpec<{ limit: number; inboxOnly?: boolean; folderId?: string }> {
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
            // 任务作用域先于模型参数生效：模型传的 folderId 只能进一步收窄。
            ...taskScopeWhere(task),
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

export function readDocTool(
  task: ToolTask,
  ledger: RunLedger,
  readPolicy: ReadPolicy,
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
      if (args.mode === "full" && !readPolicy.canFullRead()) {
        return {
          text:
            "预算进入收尾阶段，已禁止再调用 read_doc mode=full。请基于已读内容立即产出报告或提案，" +
            "然后调用 finish_task。",
        };
      }
      const ownerId = ctx?.ownerId ?? task.ownerId;
      const visibility = await loadVisibility(ownerId);
      const doc = await prisma.document.findFirst({
        where: {
          AND: [
            { id: args.docId },
            docVisibleWhere(visibility, "view"),
            ...taskScopeWhere(task),
          ],
        },
        select: { id: true, title: true, summary: true, content: true, inbox: true, updatedAt: true },
      });
      if (!doc) {
        return {
          text:
            `找不到文档、你没有权限，或它不在本次任务的作用域内：docId=${args.docId}。` +
            "作用域是硬限制，不要重复尝试同一个 id；用 list_docs / search_docs 在范围内重新找。",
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
        budget: ledger.readBudget,
        docId: doc.id,
        title: doc.title,
        contentLength: doc.content.length,
        offset: args.offset ?? 0,
        maxChars: MAX_READ_CHARS,
      });
      if (!check.ok) {
        return { text: check.text };
      }
      ledger.readBudget = check.next;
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

export function searchDocsTool(
  task: ToolTask,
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
        {
          visibility,
          // 作用域先合并，显式 inboxOnly 只能进一步收窄（两者都是 AND 语义）。
          ...scopeSearchFilters(task.scope ?? {}),
          ...(args.inboxOnly ? { inbox: true } : {}),
        },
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

export function getRelatedTool(task: ToolTask): ToolSpec<{ docId: string; limit: number }> {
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
      // 目标文档本身也要在作用域内：越界的目标连"相关文档"都不能看。
      const scopeWhere = taskScopeWhere(task);
      if (scopeWhere.length > 0) {
        const inScope = await prisma.document.count({
          where: { AND: [{ id: target.id }, ...scopeWhere] },
        });
        if (inScope === 0) {
          return {
            text: `《${target.title}》不在本次任务的作用域内（作用域是硬限制）。换范围内的一篇再看。`,
          };
        }
      }
      if (hit.length === 0) {
        return {
          text: `《${target.title}》暂时没有相关文档（可能尚未建立语义向量，或库内没有相近内容）。不要编造相关文档。`,
        };
      }
      // 相关推荐同样按作用域收口：作用域外的文档既不能出现，也不能被当成素材。
      const rows = await prisma.document.findMany({
        where: {
          id: { in: hit.map((h) => h.id) },
          ...(scopeWhere.length > 0 ? { AND: scopeWhere } : {}),
        },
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
        .filter((h) => byId.has(h.id))
        .map((h) => docLine(byId.get(h.id)!));
      if (lines.length === 0) return { text: "相关文档已不可见，换一篇再看。" };
      return {
        text:
          `<<<DOCS>>>\n${lines.join("\n")}\n<<<END>>>\n` +
          `《${target.title}》的相关文档 ${lines.length} 篇（相似度优先）。`,
      };
    },
  };
}
