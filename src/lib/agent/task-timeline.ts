import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

import { clampTaskEventSummary, type TaskEventType } from "./task-events";

/**
 * 任务时间线（任务对话收敛方案 P2）：给对话任务卡的步骤时间线用。
 *
 * 抽成独立模块，供 queue（建/抢/收尾）与 task-machine（统一状态迁移）共用，
 * 避免 task-machine 与 queue 互相 import 成环。
 *
 * 落库序号在任务内递增（单 worker 串行 + 终态互斥，正常情况下不会并发冲突）。
 * 事件是旁路：写失败不打断任务主流程，但必须留痕（可观测性规矩）。
 */
export async function appendTaskEvent(
  taskId: string,
  type: TaskEventType,
  summary: string,
): Promise<void> {
  const text = clampTaskEventSummary(summary);
  if (!text) return;
  try {
    const last = await prisma.agentTaskEvent.findFirst({
      where: { taskId },
      orderBy: { ordinal: "desc" },
      select: { ordinal: true },
    });
    await prisma.agentTaskEvent.create({
      data: { taskId, ordinal: (last?.ordinal ?? 0) + 1, type, summary: text },
    });
  } catch (e) {
    logEvent("agent.task_event_failed", {
      taskId: taskId.slice(0, 8),
      type,
      reason: e instanceof Error ? e.message.slice(0, 120) : "unknown",
    });
  }
}
