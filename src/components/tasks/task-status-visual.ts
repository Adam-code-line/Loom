import type { TaskStatus } from "@/lib/agent/types";

/**
 * 任务状态点的视觉映射（工作台与对话右栏共用）。
 *
 * 状态集合穷尽 `TaskStatus`：新增状态时这里会编译报错；未知历史状态与
 * `taskStatusMeta` 的降级一致，用中性灰点兜底。
 */
export const TASK_STATUS_DOT_CLASS: Record<TaskStatus, string> = {
  queued: "bg-muted-foreground/40",
  running: "bg-brand",
  awaiting_review: "bg-warning",
  done: "bg-success",
  failed: "bg-destructive",
  canceled: "bg-muted-foreground/30",
  expired: "bg-muted-foreground/30",
};

export function taskStatusDotClass(status: string): string {
  return status in TASK_STATUS_DOT_CLASS
    ? TASK_STATUS_DOT_CLASS[status as TaskStatus]
    : "bg-muted-foreground/40";
}
