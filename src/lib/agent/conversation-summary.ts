import type { ConversationTaskSummary } from "@/lib/chat/types";

import { isInFlightTaskStatus } from "./task-status";

/**
 * 会话列表的「关联任务摘要」纯函数（任务对话收敛方案 P1）。
 *
 * 不碰 prisma / IO：路由把任务行与 pending 提案计数传进来，这里决定每个会话
 * 展示哪条任务——顺序固定，避免不同页面各挑一条导致状态口径不一致：
 *   运行中 > 待签收（有待处理提案） > 失败 > 其他待签收 > 最近一条
 */

export interface ConversationTaskRow {
  id: string;
  kind: string;
  status: string;
  conversationId: string | null;
  /** 创建时间毫秒数（同优先级时取最新）。 */
  createdAt: number;
}

function taskRank(status: string, pendingProposals: number): number {
  if (isInFlightTaskStatus(status)) return 4;
  if (status === "awaiting_review" && pendingProposals > 0) return 3;
  if (status === "failed") return 2;
  if (status === "awaiting_review") return 1;
  return 0;
}

/** 每个会话挑一条最有代表性的关联任务。 */
export function buildConversationTaskSummaries(
  tasks: readonly ConversationTaskRow[],
  pendingByTask: ReadonlyMap<string, number>,
): Map<string, ConversationTaskSummary> {
  const picked = new Map<
    string,
    { summary: ConversationTaskSummary; rank: number; createdAt: number }
  >();

  for (const task of tasks) {
    if (!task.conversationId) continue;
    const pendingProposals = pendingByTask.get(task.id) ?? 0;
    const rank = taskRank(task.status, pendingProposals);
    const summary: ConversationTaskSummary = {
      id: task.id,
      kind: task.kind,
      status: task.status,
      pendingProposals,
    };
    const current = picked.get(task.conversationId);
    if (
      !current ||
      rank > current.rank ||
      (rank === current.rank && task.createdAt > current.createdAt)
    ) {
      picked.set(task.conversationId, { summary, rank, createdAt: task.createdAt });
    }
  }

  return new Map([...picked.entries()].map(([conversationId, value]) => [conversationId, value.summary]));
}
