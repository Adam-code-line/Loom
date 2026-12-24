import type { Prisma } from "@prisma/client";
import { Prisma as PrismaNs } from "@prisma/client";

import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

import { appendTaskEvent } from "./task-timeline";
import { RERUNNABLE_TASK_STATUSES } from "./task-status";
import {
  classifyStuckTasks,
  type StuckTaskInput,
  type TaskStatus,
} from "./types";

/**
 * 任务状态机（评估 P0-2 / 批 2）：允许迁移表 + 带条件更新的统一入口。
 *
 * 此前 queued→running、running→queued/done/failed、awaiting_review→done/expired、
 * queued→canceled 等迁移散落在 queue / review / cleanup / rerun / cancel 路由里，
 * 各自手写 updateMany。这里收口为：
 *   - `TASK_TRANSITIONS` / `canTransition`（纯函数，verify 直测迁移矩阵）；
 *   - `transitionTask` / `transitionTasks`（条件更新 + 终态写 finishedAt + 可选时间线）；
 *   - `settleReviewedTask`（签收收尾与巡检收敛共用的同一套判定）；
 *   - `markTaskSuperseded`（重跑取代旧任务的唯一写入口）。
 *
 * 约定：终态（done / failed / canceled / expired）不可回溯；条件更新用
 * `where status in from` 保证并发下不覆盖已被取消 / 被租约收回的终态行。
 */

/** 允许的状态迁移矩阵（终态为空数组）。 */
export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  queued: ["running", "canceled"],
  // canceled 覆盖既有清理路径（去重清理会取消在飞/待签收任务）与批 3 协作式取消。
  running: ["queued", "done", "awaiting_review", "failed", "canceled"],
  awaiting_review: ["done", "expired", "canceled"],
  done: [],
  failed: [],
  canceled: [],
  expired: [],
};

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TASK_TRANSITIONS[status].length === 0;
}

export interface TransitionTaskInput {
  taskId: string;
  /** 允许的源状态（一个或多个；表中每条 from→to 都必须是合法迁移）。 */
  from: readonly TaskStatus[];
  to: TaskStatus;
  /** 额外更新字段（output / error / attempts 等）。 */
  data?: Prisma.AgentTaskUpdateManyMutationInput;
  /** 附加 where 条件（如 ownerId）。 */
  where?: Prisma.AgentTaskWhereInput;
  now?: Date;
  /** 写任务时间线（finish 类型）的摘要；不传不写。 */
  taskEvent?: string;
}

function assertTransitions(from: readonly TaskStatus[], to: TaskStatus): void {
  for (const source of from) {
    if (!canTransition(source, to)) {
      throw new Error(`非法任务状态迁移：${source} → ${to}`);
    }
  }
}

/**
 * 统一状态迁移入口：条件更新（status in from）+ 终态写 finishedAt + 可选时间线。
 * 返回是否真正迁移（并发下被别人先改则 false，调用方据此决定是否记事件）。
 */
export async function transitionTask(input: TransitionTaskInput): Promise<boolean> {
  assertTransitions(input.from, input.to);
  const now = input.now ?? new Date();
  const changed = await prisma.agentTask.updateMany({
    where: {
      AND: [
        { id: input.taskId, status: { in: [...input.from] } },
        ...(input.where ? [input.where] : []),
      ],
    },
    data: {
      status: input.to,
      ...(isTerminalTaskStatus(input.to) ? { finishedAt: now } : {}),
      ...input.data,
    },
  });
  if (changed.count === 1 && input.taskEvent) {
    await appendTaskEvent(input.taskId, "finish", input.taskEvent);
  }
  return changed.count === 1;
}

/** 批量迁移（巡检收敛 / 清理批量取消）：同一组源状态与目标状态，返回受影响条数。 */
export async function transitionTasks(input: {
  ids: readonly string[];
  from: readonly TaskStatus[];
  to: TaskStatus;
  data?: Prisma.AgentTaskUpdateManyMutationInput;
  where?: Prisma.AgentTaskWhereInput;
  now?: Date;
}): Promise<number> {
  if (input.ids.length === 0) return 0;
  assertTransitions(input.from, input.to);
  const now = input.now ?? new Date();
  const changed = await prisma.agentTask.updateMany({
    where: {
      AND: [
        { id: { in: [...input.ids] }, status: { in: [...input.from] } },
        ...(input.where ? [input.where] : []),
      ],
    },
    data: {
      status: input.to,
      ...(isTerminalTaskStatus(input.to) ? { finishedAt: now } : {}),
      ...input.data,
    },
  });
  return changed.count;
}

export type ReviewedSettlement = "done" | "expired" | "pending" | "skipped";

/**
 * 待签收任务的收尾判定（签收出口与巡检收敛共用同一口径）：
 *   - 还有 pending 提案 → 不动（pending）；
 *   - 提案全部处理且有人工动作（accepted/rejected）→ done；
 *   - 全部失效/被取代、没有任何人工动作 → expired；
 *   - 仅对 awaiting_review 生效（running 时提前签收不会误关）。
 *
 * 判定本身走纯函数 `classifyStuckTasks`，与 reconciler 不会出现两套口径。
 */
export async function settleReviewedTask(
  taskId: string,
  now: number = Date.now(),
): Promise<ReviewedSettlement> {
  const task = await prisma.agentTask.findUnique({
    where: { id: taskId },
    select: { status: true, finishedAt: true },
  });
  if (!task || task.status !== "awaiting_review") return "skipped";

  const grouped = await prisma.agentProposal.groupBy({
    by: ["status"],
    where: { taskId },
    _count: { _all: true },
  });
  const counts = { pending: 0, accepted: 0, rejected: 0 };
  for (const row of grouped) {
    if (row.status === "pending") counts.pending += row._count._all;
    else if (row.status === "accepted") counts.accepted += row._count._all;
    else if (row.status === "rejected") counts.rejected += row._count._all;
  }
  if (counts.pending > 0) return "pending";

  const input: StuckTaskInput = {
    id: taskId,
    finishedAt: task.finishedAt,
    ...counts,
  };
  const plan = classifyStuckTasks([input], now);
  if (plan.doneIds.includes(taskId)) {
    const settled = await transitionTask({
      taskId,
      from: ["awaiting_review"],
      to: "done",
      now: new Date(now),
    });
    if (settled) {
      logEvent("agent.task.reviewed", { taskId: taskId.slice(0, 8) });
    }
    return settled ? "done" : "skipped";
  }
  if (plan.expiredIds.includes(taskId)) {
    // 无人工动作的待签收：提案过期（如还有 pending 已在上方返回）+ 任务 expired。
    await prisma.agentProposal.updateMany({
      where: { taskId, status: "pending" },
      data: { status: "stale", reviewedAt: new Date(now) },
    });
    const settled = await transitionTask({
      taskId,
      from: ["awaiting_review"],
      to: "expired",
      now: new Date(now),
      taskEvent: "过期：长时间未签收",
    });
    return settled ? "expired" : "skipped";
  }
  return "pending";
}

/**
 * 抢占一条 queued 任务并原子置 running（批 3：统一 SQL 抢占，去掉双路径）。
 *
 * 一条 `UPDATE … FROM (SELECT … FOR UPDATE SKIP LOCKED)` 完成「选 + 抢」：
 *   - `busyOwners` 是本进程的忙集（同 owner 任务不并发）；
 *   - `NOT EXISTS running` 兜住跨进程 / 忙集丢失（与单机语义一致）；
 *   - 多 worker 各抢各的，不互相等待（SKIP LOCKED）。
 * 返回抢占后的行；没有可跑的返回 null。
 */
export async function claimNextQueuedTask(
  busyOwners: ReadonlySet<string>,
  workerId?: string,
) {
  const owners = [...busyOwners];
  const busyClause =
    owners.length > 0
      ? PrismaNs.sql`AND c."ownerId" NOT IN (${PrismaNs.join(owners)})`
      : PrismaNs.empty;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(PrismaNs.sql`
    UPDATE "AgentTask" AS t
    SET status = 'running',
        "startedAt" = NOW(),
        "leaseOwner" = ${workerId ?? null},
        attempts = attempts + 1
    FROM (
      SELECT c.id FROM "AgentTask" c
      WHERE c.status = 'queued'
        ${busyClause}
        AND NOT EXISTS (
          SELECT 1 FROM "AgentTask" r
          WHERE r."ownerId" = c."ownerId" AND r.status = 'running'
        )
      ORDER BY c.priority DESC, c."createdAt" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    ) AS picked
    WHERE t.id = picked.id
    RETURNING t.id
  `);
  if (rows.length === 0) return null;
  return prisma.agentTask.findUnique({ where: { id: rows[0].id } });
}

/** running 任务是否被请求取消（runner 每步前查一次；成本一条主键查询）。 */
export async function isTaskCancelRequested(taskId: string): Promise<boolean> {
  const row = await prisma.agentTask.findUnique({
    where: { id: taskId },
    select: { cancelRequestedAt: true },
  });
  return Boolean(row?.cancelRequestedAt);
}

/**
 * running 任务按请求取消：写 canceled 终态（保留已产提案与事件链）。
 * 条件更新保证与「任务刚好跑完」互斥——已进终态就不覆盖。
 */
export async function cancelRunningTask(taskId: string): Promise<boolean> {
  const done = await transitionTask({
    taskId,
    from: ["running"],
    to: "canceled",
    data: { error: "canceled_by_user", leaseOwner: null },
    taskEvent: "已按请求取消（已产提案保留）",
  });
  if (done) {
    logEvent("agent.task.canceled", { taskId: taskId.slice(0, 8), phase: "running" });
  }
  return done;
}

/**
 * 请求取消一条 running 任务：只落标记，不等它当场停。
 * 返回 false = 任务已不在 running（可能刚落终态），由调用方按状态给提示。
 */
export async function requestTaskCancel(taskId: string, ownerId: string): Promise<boolean> {
  const done = await prisma.agentTask.updateMany({
    where: {
      id: taskId,
      ownerId,
      status: "running",
      cancelRequestedAt: null,
    },
    data: { cancelRequestedAt: new Date() },
  });
  return done.count === 1;
}

const RERUNNABLE_STATUSES = new Set<string>(RERUNNABLE_TASK_STATUSES);

/**
 * 标记旧任务已被新任务取代（保留原终态，审计链不断）。
 *
 * 只有「可重跑终态」的旧任务才标记：任务台据此把已重试的失败 / 已取消 / 已过期
 * 任务移出活跃与待处理，避免用户在重试成功后仍看到旧失败项挂在「待你处理」。
 */
export async function markTaskSuperseded(
  task: { id: string; status: string },
  newTaskId: string,
): Promise<boolean> {
  if (!RERUNNABLE_STATUSES.has(task.status) || task.id === newTaskId) return false;
  const done = await prisma.agentTask.updateMany({
    where: {
      id: task.id,
      status: { in: [...RERUNNABLE_TASK_STATUSES] },
      supersededByTaskId: null,
    },
    data: { supersededByTaskId: newTaskId },
  });
  return done.count === 1;
}
