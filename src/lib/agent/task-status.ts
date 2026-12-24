import { TASK_STATUSES, type TaskStatus } from "./types";

/**
 * 任务状态的**唯一来源**（领域口径单一来源修复方案 P3）。
 *
 * 组件不再各自维护 `Record<string, string>` 文案表与 `Set` 状态集合：
 *   - 新增状态时，`Record<TaskStatus, …>` 会编译报错；
 *   - 「活跃 / 在跑 / 待签收 / 已收尾」的分组只在这里定义；
 *   - 未知历史状态集中走 `UNKNOWN_TASK_STATUS` 降级，不在各处各猜一次。
 */
export type TaskStatusGroup = "in_flight" | "review" | "recoverable" | "closed";

export interface TaskStatusMeta {
  label: string;
  /** in_flight = 在跑；review = 待人签收；recoverable = 失败待处理；closed = 已收尾。 */
  group: TaskStatusGroup;
  /** 终态：不再自动刷新，但失败 / 过期仍可重跑。 */
  terminal: boolean;
  /** 需要用户动手（签收或重跑）。 */
  actionable: boolean;
}

export const TASK_STATUS_META: Record<TaskStatus, TaskStatusMeta> = {
  queued: { label: "排队中", group: "in_flight", terminal: false, actionable: false },
  running: { label: "运行中", group: "in_flight", terminal: false, actionable: false },
  awaiting_review: { label: "待签收", group: "review", terminal: false, actionable: true },
  done: { label: "已完成", group: "closed", terminal: true, actionable: false },
  failed: { label: "失败", group: "recoverable", terminal: true, actionable: true },
  canceled: { label: "已取消", group: "closed", terminal: true, actionable: false },
  expired: { label: "已过期", group: "closed", terminal: true, actionable: true },
};

/** 未知历史状态的统一降级：不当作活跃，不触发自动刷新，文案保守。 */
const UNKNOWN_TASK_STATUS: TaskStatusMeta = {
  label: "已派发",
  group: "closed",
  terminal: true,
  actionable: false,
};

export function isTaskStatus(value: string | null | undefined): value is TaskStatus {
  return (TASK_STATUSES as readonly string[]).includes(value ?? "");
}

export function taskStatusMeta(value: string | null | undefined): TaskStatusMeta {
  return isTaskStatus(value) ? TASK_STATUS_META[value] : UNKNOWN_TASK_STATUS;
}

/** 仍在后台跑（含排队）：决定是否轮询 / 自动刷新。 */
export function isInFlightTaskStatus(value: string | null | undefined): boolean {
  return taskStatusMeta(value).group === "in_flight";
}

/** 任务台「活跃区」：在跑 + 待签收 + 失败待处理。 */
export function isActiveTaskStatus(value: string | null | undefined): boolean {
  return taskStatusMeta(value).group !== "closed";
}

/**
 * 活跃区查询条件。顺序稳定，供 Prisma `in` 使用。
 * 注意：这里包含 failed——失败需要用户看到原因并决定是否重跑。
 */
export const ACTIVE_TASK_STATUSES: readonly TaskStatus[] = TASK_STATUSES.filter(
  (status) => TASK_STATUS_META[status].group !== "closed",
);

/** 仍在后台执行（不含待签收 / 失败）：用于去重、取消与并发判断。 */
export const IN_FLIGHT_TASK_STATUSES: readonly TaskStatus[] = TASK_STATUSES.filter(
  (status) => TASK_STATUS_META[status].group === "in_flight",
);

/** 编译请求视为「进行中」的状态：在跑 + 待签收。 */
export const COMPILE_INFLIGHT_TASK_STATUSES: readonly TaskStatus[] = TASK_STATUSES.filter(
  (status) => {
    const group = TASK_STATUS_META[status].group;
    return group === "in_flight" || group === "review";
  },
);

/**
 * 去重口径的「已占位」状态（批 3，拍板 3）：在跑 + 待签收。
 *
 * 手动连点体检 / 简报时，已有的待签收任务就是同一份产出，再排一条只会产出
 * 两份互相竞争的提案——所以去重必须覆盖 awaiting_review。
 * 与数据库部分唯一索引（migration 20261224100000）同一口径。
 */
export const DEDUPE_TASK_STATUSES: readonly TaskStatus[] = TASK_STATUSES.filter(
  (status) => {
    const group = TASK_STATUS_META[status].group;
    return group === "in_flight" || group === "review";
  },
);

/** 允许重新生成 / 重试的终态。 */
export const RERUNNABLE_TASK_STATUSES: readonly TaskStatus[] = ["failed", "canceled", "expired"];
