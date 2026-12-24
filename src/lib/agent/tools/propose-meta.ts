import { z } from "zod";

import { prisma } from "@/lib/db";
import type { ToolSpec } from "@/lib/extensions/types";
import { INDEX_PAGE_TITLE } from "@/lib/wiki/index-tree";
import { structureNodeMap } from "@/lib/wiki/index-structure";
import { WIKI_STRUCTURE_PROPOSAL_LIMITS } from "@/lib/wiki/limits";
import { loadWikiStructure } from "@/lib/wiki/load-index-structure";

import { maybeAutoApplyLowRisk } from "../low-risk-auto";
import { loadEditableDoc } from "../metadata-apply";
import { MAX_TAG_LENGTH, createAgentProposal } from "../proposals";
import type { ToolTask } from "../run-context";

/**
 * Agent 元数据 / 结构提案工具：propose_tags / propose_move / propose_wiki_structure。
 *
 * 低风险元数据（标签追加 / 移动目录）通过 `maybeAutoApplyLowRisk` 单一策略判定
 * 是否自动生效；本文件不再直接读偏好、迁就落库结果或手写自动生效事件。
 */

/** propose_tags：给目标文档追加人工标签（低风险；只加不删，自动生效开启时直接落库）。 */
export function proposeTagsTool(task: ToolTask): ToolSpec<{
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
      const auto = await maybeAutoApplyLowRisk({
        ownerId: task.ownerId,
        docId: args.docId,
        kind: "tag_suggestions",
        add: args.add,
      });
      if (auto.status === "applied") {
        return {
          text:
            `已直接为文档 ${auto.docId} 追加 ${auto.added.length} 个标签（低风险自动生效，无需签收）。` +
            "不要把它写进 finish_task 的 proposalIds。",
          meta: {
            autoApplied: true,
            kind: "tag_suggestions",
            docId: auto.docId,
            added: auto.added.length,
          },
        };
      }
      if (auto.status === "doc_missing") {
        return {
          text: `找不到文档或你没有写权限：docId=${args.docId}。不要重复尝试同一个 id，用 list_docs 重新找。`,
        };
      }
      if (auto.status === "no_change") {
        return {
          text: "这些标签已在文档上或已被用户拒绝，无需再提，也不要写进 proposalIds。",
          meta: { autoApplied: false, kind: "tag_suggestions", docId: auto.docId },
        };
      }
      // disabled / conflict：走正常提案路径（conflict 降级成提案让用户签收）。
      const doc = await loadEditableDoc(task.ownerId, args.docId);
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
export function proposeMoveTool(task: ToolTask): ToolSpec<{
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
      const auto = await maybeAutoApplyLowRisk({
        ownerId: task.ownerId,
        docId: args.docId,
        kind: "move",
        folderId: args.folderId,
      });
      if (auto.status === "applied") {
        return {
          text:
            `已直接把文档 ${auto.docId} 移动到${args.folderId ? "目标文件夹" : "顶层"}` +
            "（低风险自动生效，无需签收）。不要把它写进 finish_task 的 proposalIds。",
          meta: { autoApplied: true, kind: "move", docId: auto.docId },
        };
      }
      if (auto.status === "doc_missing") {
        return {
          text: `找不到文档或你没有写权限：docId=${args.docId}。不要重复尝试同一个 id，用 list_docs 重新找。`,
        };
      }
      if (auto.status === "folder_missing") {
        return {
          text:
            `文件夹不存在：folderId=${args.folderId}。只能从任务提示的【可选文件夹】里选；` +
            "没有合适的文件夹就不提移动，或传 null 表示移回顶层。",
        };
      }
      // disabled / conflict：走正常提案路径。
      const doc = await loadEditableDoc(task.ownerId, args.docId);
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

/* ------------------------------ propose_wiki_structure（P3） ------------------------------ */

/**
 * propose_wiki_structure：一次可整批签收的索引结构调整。
 *
 * 工具侧只校验「id 真实存在 + 父级是索引 + 动作确实有变化」；
 * 类型 / 草稿 / 环 / locked 的判定统一交给签收侧的 `applyNavigationPlan`
 * （与手动拖拽同一套校验），这里不复制第二套规则。
 */
export function proposeWikiStructureTool(task: ToolTask): ToolSpec<{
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
          "用户签收后才会落库；finish_task 的 proposalIds 里要包含这个 id。",
        meta: { proposalId: proposal.id, kind: "wiki_structure" },
      };
    },
  };
}
