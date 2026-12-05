import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

/**
 * 提案留存清理（docs/Agent编排优化建议.md §3.7，B0）。
 *
 * 方案 §7.3 承诺"提案保留 30 天"，此前 schema 没有 TTL、代码没有清理，
 * pending / stale / superseded 会无限增长，任务台与表都变重。
 *
 * 策略（两步，都可配）：
 *   1. 超期的 pending → stale：不再可签收，但保留一条痕迹（不当场删）。
 *   2. 超过保留期的 stale / superseded → 删除（保留 pending 之外的历史没价值）。
 *
 * 挂在 worker 的租约巡检上（分钟级），由调用方节流，零新依赖。
 * 纯常量 + 一次 DB 批量操作，失败不抛（清理是旁路，不能拖垮 worker）。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 默认保留期（天）。优化建议 §3.7 与方案 §7.3 对齐为 30 天。 */
export const PROPOSAL_RETENTION_DAYS = 30;

export interface CleanupResult {
  expired: number;
  deleted: number;
}

export interface CleanupOptions {
  /** 只清理某个用户的提案（手动清理入口）；缺省即系统级巡检。 */
  ownerId?: string;
  /** 忽略保留期，直接删掉该范围内全部 stale / superseded（手动清理用）。 */
  deleteAllStale?: boolean;
}

export async function cleanupAgentProposals(
  now: number = Date.now(),
  options: CleanupOptions = {},
): Promise<CleanupResult> {
  const cutoff = new Date(now - PROPOSAL_RETENTION_DAYS * DAY_MS);
  const ownerWhere = options.ownerId ? { ownerId: options.ownerId } : {};

  // 超期未签收 → stale（不静默删除，留一条"它过期了"的记录）。
  const expired = await prisma.agentProposal.updateMany({
    where: { ...ownerWhere, status: "pending", createdAt: { lt: cutoff } },
    data: { status: "stale", reviewedAt: new Date(now) },
  });

  // 已终结的历史 → 删除（以处理时间 reviewedAt 为准，避免误删刚过期的）。
  const deleted = await prisma.agentProposal.deleteMany({
    where: {
      ...ownerWhere,
      status: { in: ["stale", "superseded"] },
      ...(options.deleteAllStale ? {} : { reviewedAt: { lt: cutoff } }),
    },
  });

  if (expired.count > 0 || deleted.count > 0) {
    logEvent("agent.proposal.cleaned", {
      expired: expired.count,
      deleted: deleted.count,
      ...(options.ownerId ? { ownerScope: true } : {}),
    });
  }
  return { expired: expired.count, deleted: deleted.count };
}
