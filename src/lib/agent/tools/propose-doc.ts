import { z } from "zod";

import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { AGENT_WRITABLE_DOC_KINDS } from "@/lib/documents/taxonomy";
import type { ToolSpec } from "@/lib/extensions/types";
import { filterVisibleSourceIds } from "@/lib/wiki/sources";

import { autoFinalizeReport } from "../finalize";
import { loadEditableDoc } from "../metadata-apply";
import {
  MAX_EDIT_CONTENT,
  MAX_NEW_DOC_CONTENT,
  MAX_TAG_LENGTH,
  createAgentProposal,
  filterLinkSuggestions,
} from "../proposals";
import type { RunLedger, ToolTask } from "../run-context";

/**
 * Agent 文档类提案工具：propose_new_doc / propose_merge / propose_edit / propose_links。
 * 正文变更永远是提案（用户签收后才落库）；固定报告可按偏好自动入库（finalize.ts）。
 */

/**
 * propose_new_doc：新建一篇正式文档的建议。
 * 接受时走 review.ts 的 createDoc 路径（拍板 ②：审阅即转正，inbox=false）。
 */
export function proposeNewDocTool(
  task: ToolTask,
  ledger: RunLedger,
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
        ledger.deliverable = { docId: filed.docId, title: args.title };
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
export function proposeMergeTool(task: ToolTask): ToolSpec<{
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

/**
 * propose_edit：整篇改写建议（用户签收后才生效）。
 * baseUpdatedAt 由服务端在建提案时从当前行读取（AgentProposal.baseUpdatedAt），
 * 签收时比对——文档被别处改过 → 提案自动 stale（与 PATCH 409 同语义）。
 */
export function proposeEditTool(task: ToolTask): ToolSpec<{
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
      const doc = await loadEditableDoc(task.ownerId, args.docId);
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
export function proposeLinksTool(task: ToolTask): ToolSpec<{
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
      const doc = await loadEditableDoc(task.ownerId, args.docId);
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
