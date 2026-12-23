import type { PendingProposalView } from "@/components/tasks/ProposalReview";
import { diffLines, diffStats } from "@/lib/documents/diff";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";

import {
  parseProposalPayload,
  type EditPayload,
  type LinkSuggestionsPayload,
  type MergePayload,
  type MovePayload,
  type NewDocPayload,
  type TagsPayload,
  type WikiStructurePayload,
} from "./proposals";
import { KIND_LABELS, LOW_RISK_PROPOSAL_KINDS, type TaskKind } from "./types";

/**
 * 提案行 → 审阅视图模型（B2 抽出，/tasks 与 /tasks/[id] 共用）。
 *
 * 视图里的 diff、目录路径、相对时间都在服务端算好——客户端组件只渲染，
 * 不碰 Date / prisma。抽成纯函数后，两个页面不会出现"一个截 60 行、
 * 一个展示全文"的口径漂移。
 */

export interface ProposalRow {
  id: string;
  kind: string;
  rationale: string;
  createdAt: Date;
  taskId: string;
  targetDocId: string | null;
  payload: string;
}

export interface ProposalTask {
  kind: string;
  goal: string;
}

export interface ProposalTargetDoc {
  title: string;
  content: string;
}

/**
 * 收集一批提案要查标题 / 正文的文档 id（目标文档 + 合并来源 + 索引结构引用）。
 * 工作台、任务详情与对话任务卡的提案装配共用这一份，别各自再扫一遍 payload。
 */
export function collectProposalDocIds(
  rows: ReadonlyArray<{ kind: string; targetDocId: string | null; payload: string }>,
): string[] {
  const ids = new Set<string>();
  const add = (id: string | null | undefined) => {
    if (id) ids.add(id);
  };
  for (const row of rows) {
    add(row.targetDocId);
    const payload = parseProposalPayload(row.kind, row.payload);
    if (!payload) continue;
    if (row.kind === "merge") {
      for (const id of (payload as MergePayload).sourceDocIds) add(id);
    } else if (row.kind === "wiki_structure") {
      const p = payload as WikiStructurePayload;
      for (const move of p.moves) {
        add(move.documentId);
        add(move.parentId);
      }
      for (const create of p.creates) add(create.parentId);
    }
  }
  return [...ids];
}

/** 默认完整 diff 的行数上限（超出才标记 truncated）。 */
export const DEFAULT_MAX_DIFF_LINES = 2000;

export function toPendingProposalView(input: {
  row: ProposalRow;
  task: ProposalTask | undefined;
  doc: ProposalTargetDoc | undefined;
  folderPathOf: (id: string | null) => string;
  /** 合并提案的来源标题解析（来源不是 targetDocId，需要单独查）。 */
  docTitleOf?: (id: string) => string | undefined;
  maxDiffLines?: number;
}): PendingProposalView {
  const { row, task, doc, folderPathOf, docTitleOf, maxDiffLines = DEFAULT_MAX_DIFF_LINES } = input;
  const taskKind = (task?.kind ?? "custom") as TaskKind;
  const base: PendingProposalView = {
    id: row.id,
    kind: row.kind,
    rationale: row.rationale,
    timeLabel: formatRelativeTime(row.createdAt.getTime()),
    taskId: row.taskId,
    taskLabel: KIND_LABELS[taskKind] ?? taskKind,
    taskGoal: task?.goal ? markdownToPlainText(task.goal, 48) : "",
    lowRisk: (LOW_RISK_PROPOSAL_KINDS as readonly string[]).includes(row.kind),
    docTitle: doc?.title ?? null,
  };

  const payload = parseProposalPayload(row.kind, row.payload);
  if (!payload) return { ...base, broken: true };

  if (row.kind === "new_doc") {
    const p = payload as NewDocPayload;
    return {
      ...base,
      newDoc: { title: p.title, docKind: p.docKind, tags: p.tags, content: p.content },
    };
  }
  if (row.kind === "merge") {
    const p = payload as MergePayload;
    return {
      ...base,
      merge: {
        title: p.title,
        content: p.content,
        tags: p.tags,
        sourceCount: p.sourceDocIds.length,
        sourceTitles: p.sourceDocIds.map(
          (id) => docTitleOf?.(id) ?? `文档 ${id.slice(0, 8)}`,
        ),
      },
    };
  }
  if (row.kind === "tag_suggestions") {
    const p = payload as TagsPayload;
    return { ...base, tags: { add: p.add, remove: p.remove } };
  }
  if (row.kind === "move") {
    const p = payload as MovePayload;
    return { ...base, move: { folderId: p.folderId, folderPath: folderPathOf(p.folderId) } };
  }
  if (row.kind === "edit_doc") {
    const p = payload as EditPayload;
    const lines = doc ? diffLines(doc.content, p.newContent) : [];
    const stats = diffStats(lines);
    return {
      ...base,
      edit: {
        title: p.title,
        added: stats.added,
        removed: stats.removed,
        truncated: lines.length > maxDiffLines,
        lines: lines.slice(0, maxDiffLines),
        proposedContent: p.newContent,
      },
    };
  }
  if (row.kind === "link_suggestions") {
    const p = payload as LinkSuggestionsPayload;
    return { ...base, links: p.links };
  }
  if (row.kind === "wiki_structure") {
    const p = payload as WikiStructurePayload;
    // 标题来自调用方一次性批量查的可见文档；查不到就如实显示"已不可见"，
    // 不在客户端猜标题（提案可能引用了之后被删 / 撤权的节点）。
    const titleOf = (id: string): string =>
      docTitleOf?.(id) ?? `（节点已不可见：${id.slice(0, 8)}）`;
    const parentLabel = (id: string | null): string => (id === null ? "根目录" : titleOf(id));
    return {
      ...base,
      structure: {
        summary: p.summary,
        moves: p.moves.map((move) => ({
          documentId: move.documentId,
          title: titleOf(move.documentId),
          parentLabel: parentLabel(move.parentId),
        })),
        creates: p.creates.map((create) => ({
          title: create.title,
          parentLabel: parentLabel(create.parentId),
        })),
      },
    };
  }
  return { ...base, broken: true };
}
