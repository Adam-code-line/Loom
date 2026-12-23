import type { PendingProposalView } from "@/components/tasks/ProposalReview";
import { prisma } from "@/lib/db";
import { loadVisibility, loadVisibleDocSnippets } from "@/lib/documents/access";
import { folderPath } from "@/lib/documents/folders";

import { collectProposalDocIds, toPendingProposalView, type ProposalRow } from "./views";

/**
 * 某个任务的待签收提案 → 审阅视图模型（对话任务卡 P2 用）。
 *
 * 与工作台 / 任务详情共用 `toPendingProposalView`、`collectProposalDocIds`
 * 与同一套可见性闸（撤权文档不露标题 / 正文），区别只在取数范围收窄到单个任务。
 */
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
      select: {
        id: true,
        kind: true,
        rationale: true,
        createdAt: true,
        taskId: true,
        targetDocId: true,
        payload: true,
      },
    }),
  ]);
  if (!task || pendingRows.length === 0) return [];

  const [vis, folderRows] = await Promise.all([
    loadVisibility(ownerId),
    prisma.folder.findMany({
      where: { ownerId },
      select: { id: true, name: true, parentId: true, order: true },
    }),
  ]);
  const docById = await loadVisibleDocSnippets(vis, collectProposalDocIds(pendingRows));
  const folderPathOf = (folderId: string | null): string =>
    folderId
      ? folderPath(folderRows, folderId)
          .map((node) => node.name)
          .join("/")
      : "";

  const rows: ProposalRow[] = pendingRows.map((row) => ({
    id: row.id,
    kind: row.kind,
    rationale: row.rationale,
    createdAt: row.createdAt,
    taskId: row.taskId,
    targetDocId: row.targetDocId,
    payload: row.payload,
  }));

  return rows.map((row) =>
    toPendingProposalView({
      row,
      task,
      doc: row.targetDocId ? docById.get(row.targetDocId) : undefined,
      folderPathOf,
      docTitleOf: (docId) => docById.get(docId)?.title,
      maxDiffLines,
    }),
  );
}
