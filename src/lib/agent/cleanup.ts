import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

import { isBriefPayload } from "./brief";
import { STALE_PROPOSAL_STATUSES } from "./proposal-status";
import { parseProposalPayload, type NewDocPayload } from "./proposals";
import { IN_FLIGHT_TASK_STATUSES } from "./task-status";
import { classifyStuckTasks, type StuckTaskInput, type TaskKind } from "./types";

/**
 * 提案留存清理（docs/05-对话与Agent/Agent编排优化建议.md §3.7，B0）。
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
      status: { in: [...STALE_PROPOSAL_STATUSES] },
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

/* ------------------------ 简报 / 体检：在飞去重与历史重复收敛 ------------------------ */

const DEDUPE_TASK_KINDS: readonly TaskKind[] = ["daily_brief", "lint_audit"];

export interface BriefDedupResult {
  canceledTasks: number;
  supersededProposals: number;
}

interface ActiveTaskRow {
  id: string;
  kind: string;
  status: string;
  createdAt: Date;
}

/** 纯函数：同一 kind 的在飞任务只留一条（running 优先、其次最早创建），返回要取消的 id。 */
export function pickDuplicateActiveTaskIds(rows: readonly ActiveTaskRow[]): string[] {
  const byKind = new Map<string, ActiveTaskRow[]>();
  for (const row of rows) {
    const list = byKind.get(row.kind) ?? [];
    list.push(row);
    byKind.set(row.kind, list);
  }
  const ids: string[] = [];
  for (const list of byKind.values()) {
    const sorted = [...list].sort((a, b) => {
      if (a.status !== b.status) return a.status === "running" ? -1 : 1;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });
    ids.push(...sorted.slice(1).map((row) => row.id));
  }
  return ids;
}

function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** 一条 pending new_doc 若是《今日上下文》，返回它的日期键（标题日期优先）。 */
export function briefProposalDateKey(row: { payload: string; createdAt: Date }): string | null {
  const payload = parseProposalPayload("new_doc", row.payload) as NewDocPayload | null;
  if (!payload) return null;
  if (!isBriefPayload(payload)) return null;
  const m = /(\d{4}-\d{2}-\d{2})/.exec(payload.title);
  return m ? m[1] : localDateKey(row.createdAt);
}

/** 纯函数：同一天的简报提案只留最新一条，返回应置为 superseded 的 id。 */
export function pickDuplicateBriefProposalIds(
  rows: readonly { id: string; payload: string; createdAt: Date }[],
): string[] {
  const newest = new Map<string, { id: string; at: number }>();
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    const key = briefProposalDateKey(row);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(row.id);
    groups.set(key, list);
    const current = newest.get(key);
    if (!current || row.createdAt.getTime() > current.at) {
      newest.set(key, { id: row.id, at: row.createdAt.getTime() });
    }
  }
  const duplicates: string[] = [];
  for (const [key, list] of groups) {
    const keep = newest.get(key)?.id;
    duplicates.push(...list.filter((id) => id !== keep));
  }
  return duplicates;
}

/**
 * 收敛历史的重复产出（B5，用户手动入口触发，不静默删除）：
 *   - queued / running 的简报、体检任务，每个 kind 只留一条，其余置 canceled；
 *   - 同一日期的多份待签收简报提案，保留最新一份，其余置 superseded。
 *
 * 返回实际处理条数；页面据此提示"清理了 N 条"。
 */
export async function dedupeBriefArtifacts(
  ownerId: string,
  now: number = Date.now(),
): Promise<BriefDedupResult> {
  const [activeTasks, pendingNewDocs] = await Promise.all([
    prisma.agentTask.findMany({
      where: {
        ownerId,
        kind: { in: [...DEDUPE_TASK_KINDS] },
        status: { in: [...IN_FLIGHT_TASK_STATUSES] },
      },
      select: { id: true, kind: true, status: true, createdAt: true },
    }),
    prisma.agentProposal.findMany({
      where: { ownerId, status: "pending", kind: "new_doc" },
      select: { id: true, payload: true, createdAt: true },
    }),
  ]);

  const cancelIds = pickDuplicateActiveTaskIds(activeTasks);
  const canceled = cancelIds.length
    ? await prisma.agentTask.updateMany({
        where: { id: { in: cancelIds }, status: { in: [...IN_FLIGHT_TASK_STATUSES] } },
        data: { status: "canceled", finishedAt: new Date(now) },
      })
    : { count: 0 };

  const supersedeIds = pickDuplicateBriefProposalIds(pendingNewDocs);
  const superseded = supersedeIds.length
    ? await prisma.agentProposal.updateMany({
        where: { id: { in: supersedeIds }, status: "pending" },
        data: { status: "superseded", reviewedAt: new Date(now) },
      })
    : { count: 0 };

  if (canceled.count > 0 || superseded.count > 0) {
    logEvent("agent.brief.deduped", {
      canceled: canceled.count,
      superseded: superseded.count,
    });
  }
  return { canceledTasks: canceled.count, supersededProposals: superseded.count };
}

/* ------------------------ 卡住的待签收任务：收敛与过期 ------------------------ */

export interface ReconcileResult {
  done: number;
  expired: number;
  proposalsExpired: number;
}

/**
 * 把卡在 awaiting_review 的任务收敛到终态（worker 巡检 + 用户手动清理共用）。
 *
 * 背景：提案被接受/拒绝/失效后，任务行原本没有任何机制跟着收尾，于是
 * "无法签收"的任务会永远挂在待签收；提案 TTL 只清提案、不动任务。这里按
 * classifyStuckTasks 的口径补一条终态路径，不删除任何行（保留审计痕迹）。
 */
export async function reconcileStuckTasks(
  now: number = Date.now(),
  options: { ownerId?: string } = {},
): Promise<ReconcileResult> {
  const ownerWhere = options.ownerId ? { ownerId: options.ownerId } : {};
  const stuck = await prisma.agentTask.findMany({
    where: { ...ownerWhere, status: "awaiting_review" },
    select: { id: true, finishedAt: true },
  });
  if (stuck.length === 0) return { done: 0, expired: 0, proposalsExpired: 0 };

  const tally = new Map<string, { pending: number; accepted: number; rejected: number }>();
  const grouped = await prisma.agentProposal.groupBy({
    by: ["taskId", "status"],
    where: { taskId: { in: stuck.map((row) => row.id) } },
    _count: { _all: true },
  });
  for (const row of grouped) {
    const entry = tally.get(row.taskId) ?? { pending: 0, accepted: 0, rejected: 0 };
    if (row.status === "pending") entry.pending += row._count._all;
    else if (row.status === "accepted") entry.accepted += row._count._all;
    else if (row.status === "rejected") entry.rejected += row._count._all;
    tally.set(row.taskId, entry);
  }

  const rows: StuckTaskInput[] = stuck.map((row) => ({
    id: row.id,
    finishedAt: row.finishedAt,
    ...(tally.get(row.id) ?? { pending: 0, accepted: 0, rejected: 0 }),
  }));
  const plan = classifyStuckTasks(rows, now);

  const done = plan.doneIds.length
    ? (
        await prisma.agentTask.updateMany({
          where: { id: { in: plan.doneIds }, status: "awaiting_review" },
          data: { status: "done" },
        })
      ).count
    : 0;
  const proposalsExpired = plan.expireProposalTaskIds.length
    ? (
        await prisma.agentProposal.updateMany({
          where: { taskId: { in: plan.expireProposalTaskIds }, status: "pending" },
          data: { status: "stale", reviewedAt: new Date(now) },
        })
      ).count
    : 0;
  const expired = plan.expiredIds.length
    ? (
        await prisma.agentTask.updateMany({
          where: { id: { in: plan.expiredIds }, status: "awaiting_review" },
          data: { status: "expired", finishedAt: new Date(now) },
        })
      ).count
    : 0;

  if (done > 0 || expired > 0 || proposalsExpired > 0) {
    logEvent("agent.task.reconciled", { done, expired, proposalsExpired });
  }
  return { done, expired, proposalsExpired };
}
