import { loadVisibility, docVisibleWhere } from "@/lib/documents/access";
import { docKindLabel, mergedDocWhere } from "@/lib/documents/taxonomy";
import { prisma } from "@/lib/db";
import { formatRelativeTime } from "@/lib/format";

import {
  APPLIED_DIFF_MAX_LINES,
  parseAppliedDiff,
  type AppliedDiff,
} from "./change-diff";
import {
  CONTENT_CHANGE_PROPOSAL_KINDS,
  parseProposalPayload,
  proposalDefinition,
} from "./proposal-defs";
import { KIND_LABELS, type TaskKind } from "./types";

/**
 * 本会话「改动过的文档」读模型（docs/05-对话与Agent/对话产出右栏联动方案.md §十）。
 *
 * 产出列表原本只认 `Document.sourceConversationId`（新建），签收 `edit_doc` /
 * `link_suggestions` 这类"改已有文档"的提案后什么都不出现。这里按
 * `AgentProposal(status=accepted) → task.conversationId` 反查改动，与新建产出并列展示。
 *
 * 三条口径：
 *   1. diff 只读签收时存下的快照（`appliedDiff`），不拿当前正文现算——否则后续编辑会让它漂移；
 *   2. 同一文档多次改动按 documentId 聚合：保留最近一次 diff + 次数，不刷屏；
 *   3. 可见性走 `docVisibleWhere`，被并主题页走 `mergedDocWhere`：撤权 / 删除 / 重定向的文档不出条目。
 */

export interface ConversationChangeView {
  /** 最近一次改动对应的提案 id（自动弹出按它去重）。 */
  proposalId: string;
  taskId: string;
  taskLabel: string;
  kind: string;
  kindLabel: string;
  docId: string;
  docTitle: string;
  /** 文档类型文案；未分类 / 未知为空。 */
  docKindLabel: string | null;
  inbox: boolean;
  timeLabel: string;
  /** 同一文档在本会话被改过几次（聚合后）。 */
  count: number;
  /** 签收时的正文 diff 快照；元数据类提案（标签 / 移动）为 null。 */
  diff: AppliedDiff | null;
  /** 元数据类提案的一句摘要（标签增减 / 移动目标），来自提案定义表。 */
  summary: string;
}

const CHANGE_FIELDS = {
  id: true,
  kind: true,
  rationale: true,
  payload: true,
  reviewedAt: true,
  createdAt: true,
  taskId: true,
  targetDocId: true,
  appliedDocId: true,
  appliedDiff: true,
  task: { select: { kind: true } },
} as const;

export async function loadConversationChangeViews(input: {
  ownerId: string;
  conversationId: string;
  /** diff 展示行数上限（存库已截断一次，这里只负责再收窄）。 */
  maxDiffLines?: number;
}): Promise<ConversationChangeView[]> {
  const { ownerId, conversationId } = input;
  const maxDiffLines = Math.max(1, input.maxDiffLines ?? APPLIED_DIFF_MAX_LINES);

  const rows = await prisma.agentProposal.findMany({
    where: {
      ownerId,
      status: "accepted",
      kind: { in: [...CONTENT_CHANGE_PROPOSAL_KINDS] },
      task: { conversationId, ownerId },
    },
    orderBy: { reviewedAt: "desc" },
    select: CHANGE_FIELDS,
  });
  if (rows.length === 0) return [];

  const docIds = [
    ...new Set(rows.map((row) => row.appliedDocId ?? row.targetDocId).filter((id): id is string => Boolean(id))),
  ];
  if (docIds.length === 0) return [];

  const vis = await loadVisibility(ownerId);
  const docs = await prisma.document.findMany({
    where: { AND: [{ id: { in: docIds } }, docVisibleWhere(vis), mergedDocWhere()] },
    select: { id: true, title: true, docKind: true, inbox: true },
  });
  const docById = new Map(docs.map((doc) => [doc.id, doc]));

  const byDoc = new Map<string, ConversationChangeView>();
  for (const row of rows) {
    const docId = row.appliedDocId ?? row.targetDocId;
    if (!docId) continue;
    const doc = docById.get(docId);
    if (!doc) continue; // 撤权 / 删除 / 被并主题页：不出条目，也不露标题

    // 已按 reviewedAt 倒序：同一文档的第一条就是最近一次改动，后续只累加次数。
    const existing = byDoc.get(docId);
    if (existing) {
      existing.count += 1;
      continue;
    }

    const def = proposalDefinition(row.kind);
    const payload = parseProposalPayload(row.kind, row.payload);
    const summary =
      def && payload
        ? (def.summarize(payload, {
            docTitle: doc.title,
            kindLabel: def.label,
            rationale: row.rationale,
          }).detail ?? "")
        : "";

    const diff = parseAppliedDiff(row.appliedDiff);
    const taskKind = (row.task.kind ?? "custom") as TaskKind;
    byDoc.set(docId, {
      proposalId: row.id,
      taskId: row.taskId,
      taskLabel: KIND_LABELS[taskKind] ?? taskKind,
      kind: row.kind,
      kindLabel: def?.label ?? row.kind,
      docId,
      docTitle: doc.title,
      docKindLabel: doc.docKind ? docKindLabel(doc.docKind) : null,
      inbox: doc.inbox,
      timeLabel: formatRelativeTime((row.reviewedAt ?? row.createdAt).getTime()),
      count: 1,
      diff: diff && diff.lines.length > maxDiffLines
        ? { ...diff, lines: diff.lines.slice(0, maxDiffLines), truncated: true }
        : diff,
      summary,
    });
  }

  return [...byDoc.values()];
}
