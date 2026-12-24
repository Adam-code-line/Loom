import { prisma } from "@/lib/db";

import { summarizeKindQuality, type KindQuality } from "./metrics";

/**
 * 任务类型质量读模型（批 4-A）。
 *
 * 页面不自拼聚合口径（AGENTS §7.2-15）：近 N 天的提案行 + 产出它的任务类型
 * 由这里查一次，聚合交给纯函数 `summarizeKindQuality`（verify 直测）。
 *
 * 不加 `take`：窗口（默认 30 天）内全是样本，截断会让签收率静默偏小
 * （§7.2-17）。行数再涨就换成按 kind 的 SQL 聚合，口径不变。
 */

export interface AgentQualitySnapshot {
  rows: KindQuality[];
  /** 参与统计的提案总条数（页面据此区分「没有数据」与「全是 0」）。 */
  proposals: number;
  /** 统计窗口（天）。 */
  days: number;
}

export async function loadAgentQuality(
  ownerId: string,
  days: number = 30,
): Promise<AgentQualitySnapshot> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const proposals = await prisma.agentProposal.findMany({
    where: { ownerId, createdAt: { gte: since } },
    select: {
      status: true,
      editedAtReview: true,
      rejectReason: true,
      task: { select: { kind: true } },
    },
  });

  const rows = summarizeKindQuality(
    proposals.map((row) => ({
      taskKind: row.task?.kind ?? "",
      status: row.status,
      editedAtReview: row.editedAtReview,
      rejectReason: row.rejectReason,
    })),
  );
  return { rows, proposals: proposals.length, days };
}
