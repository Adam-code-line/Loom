import type { PendingProposalView } from "@/components/tasks/ProposalReview";
import { prisma } from "@/lib/db";
import { loadVisibility, loadVisibleDocSnippets } from "@/lib/documents/access";
import { folderPath } from "@/lib/documents/folders";

import { collectProposalDocIds, toPendingProposalView, type ProposalRow } from "./views";

/**
 * 待签收提案 → 审阅视图模型（对话任务卡 P2 / 对话右栏「产出」共用）。
 *
 * 与工作台 / 任务详情共用 `toPendingProposalView`、`collectProposalDocIds`
 * 与同一套可见性闸（撤权文档不露标题 / 正文）；两个入口的区别只在取数范围：
 * 单个任务（任务卡）或整个会话（右栏「待签收」分组）。
 */

/** 提案行 + 其所属任务的口径（视图模型需要 taskLabel / taskGoal）。 */
interface PendingProposalRow extends ProposalRow {
  taskKind: string;
  taskGoal: string;
}

/** 视图模型的公共字段：两条取数入口只差 where。 */
const PROPOSAL_FIELDS = {
  id: true,
  kind: true,
  rationale: true,
  createdAt: true,
  taskId: true,
  targetDocId: true,
  payload: true,
} as const;

/**
 * 一批待签收提案 → 视图模型。可见性与目录路径按 owner 一次性取，
 * 避免每个任务各查一遍。
 */
async function assemblePendingViews(input: {
  ownerId: string;
  rows: readonly PendingProposalRow[];
  maxDiffLines?: number;
}): Promise<PendingProposalView[]> {
  const { ownerId, rows, maxDiffLines } = input;
  if (rows.length === 0) return [];

  const [vis, folderRows] = await Promise.all([
    loadVisibility(ownerId),
    prisma.folder.findMany({
      where: { ownerId },
      select: { id: true, name: true, parentId: true, order: true },
    }),
  ]);
  const docById = await loadVisibleDocSnippets(vis, collectProposalDocIds(rows));
  const folderPathOf = (folderId: string | null): string =>
    folderId
      ? folderPath(folderRows, folderId)
          .map((node) => node.name)
          .join("/")
      : "";

  return rows.map((row) =>
    toPendingProposalView({
      row,
      task: { kind: row.taskKind, goal: row.taskGoal },
      doc: row.targetDocId ? docById.get(row.targetDocId) : undefined,
      folderPathOf,
      docTitleOf: (docId) => docById.get(docId)?.title,
      maxDiffLines,
    }),
  );
}

export async function loadPendingProposalViewsForTask(input: {
  ownerId: string;
  taskId: string;
  maxDiffLines?: number;
}): Promise<PendingProposalView[]> {
  const { ownerId, taskId, maxDiffLines } = input;

  const [task, pendingRows] = await Promise.all([
    prisma.agentTask.findFirst({
      where: { id: taskId, ownerId },
      select: { kind: true, goal: true },
    }),
    prisma.agentProposal.findMany({
      where: { ownerId, taskId, status: "pending" },
      orderBy: { createdAt: "asc" },
      select: PROPOSAL_FIELDS,
    }),
  ]);
  if (!task || pendingRows.length === 0) return [];

  return assemblePendingViews({
    ownerId,
    rows: pendingRows.map((row) => ({ ...row, taskKind: task.kind, taskGoal: task.goal })),
    maxDiffLines,
  });
}

/**
 * 一个会话里所有任务的待签收提案（对话右栏「产出 → 待签收」）。
 *
 * 归属口径与产出文档一致：任务发在这个会话里（`AgentTask.conversationId`），
 * 提案就属于这个会话——**签收前也是可见产出**，只是没转正。
 */
export async function loadPendingProposalViewsForConversation(input: {
  ownerId: string;
  conversationId: string;
  maxDiffLines?: number;
}): Promise<PendingProposalView[]> {
  const { ownerId, conversationId, maxDiffLines } = input;

  const pendingRows = await prisma.agentProposal.findMany({
    where: { ownerId, status: "pending", task: { conversationId, ownerId } },
    orderBy: { createdAt: "asc" },
    select: {
      ...PROPOSAL_FIELDS,
      task: { select: { kind: true, goal: true } },
    },
  });
  if (pendingRows.length === 0) return [];

  return assemblePendingViews({
    ownerId,
    rows: pendingRows.map(({ task, ...row }) => ({
      ...row,
      taskKind: task.kind,
      taskGoal: task.goal,
    })),
    maxDiffLines,
  });
}
