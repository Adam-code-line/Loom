import { prisma } from "@/lib/db";

import { createAgentTask } from "./queue";
import { supersedePendingOfTask } from "./proposals";
import { ReviewError } from "./review";
import { parseBudget, parseTaskScope, type TaskKind, type TaskSource } from "./types";

/**
 * 基于一条提案「重跑」它的来源任务（docs/05-对话与Agent/Agent编排优化建议.md §3.4，B2）。
 *
 * 场景：提案因 baseUpdatedAt 变化变成 stale——用户不想手动重建任务，
 * 点一下就用**同 kind / 目标 / 作用域 / 预算 / 模型**再跑一次。
 *
 * 不修改旧提案：stale 是合法的历史（它确实过期了），新任务产出新提案，
 * 旧的留给清理策略。这样审计链清楚：过期 → 重跑 → 新提案签收。
 * 但旧任务残留的 **pending** 提案要先收敛为 superseded（主流程审查 M9）——
 * 新任务会产出基于最新上下文的新提案，旧的不该再出现在待签收区。
 */
export async function rerunTaskFromProposal(
  proposalId: string,
  ownerId: string,
): Promise<{ taskId: string; kind: TaskKind }> {
  const proposal = await prisma.agentProposal.findUnique({
    where: { id: proposalId },
    include: { task: true },
  });
  if (!proposal || proposal.ownerId !== ownerId) {
    throw new ReviewError(404, "提案不存在");
  }
  if (!proposal.task) {
    throw new ReviewError(409, "找不到提案对应的任务，无法重跑");
  }

  const task = proposal.task;
  const kind = task.kind as TaskKind;
  await supersedePendingOfTask(task.id);
  const created = await createAgentTask({
    ownerId,
    kind,
    goal: task.goal,
    scope: parseTaskScope(task.scope),
    budget: parseBudget(task.budget, kind),
    trigger: "manual",
    source: "tasks",
    providerId: task.providerId,
    modelId: task.modelId,
  });
  return { taskId: created.id, kind };
}

/** 可重跑的任务终态：失败 / 被取消 / 已过期（成功后不允许重复跑）。 */
import { RERUNNABLE_TASK_STATUSES } from "./task-status";

const RERUNNABLE_STATUSES = new Set<string>(RERUNNABLE_TASK_STATUSES);

/**
 * 直接重跑一条任务（不依赖残留提案）。
 *
 * 场景：任务失败或超时过期，用户想"按原样再来一次"。复用同 kind / 目标 /
 * 作用域 / 预算 / 模型建一条新任务；旧任务保持原终态，审计链不断。
 * 与 `rerunTaskFromProposal` 同一口径：建新任务前先收敛旧 pending 提案（M9）。
 */
export async function rerunTask(
  taskId: string,
  ownerId: string,
): Promise<{ taskId: string; kind: TaskKind }> {
  const task = await prisma.agentTask.findFirst({
    where: { id: taskId, ownerId },
  });
  if (!task) throw new ReviewError(404, "任务不存在");
  if (!RERUNNABLE_STATUSES.has(task.status)) {
    throw new ReviewError(409, "只有失败、已取消或已过期的任务可以重跑");
  }

  const kind = task.kind as TaskKind;
  await supersedePendingOfTask(task.id);
  const created = await createAgentTask({
    ownerId,
    kind,
    goal: task.goal,
    scope: parseTaskScope(task.scope),
    budget: parseBudget(task.budget, kind),
    trigger: "manual",
    source: (task.source as TaskSource) || "tasks",
    providerId: task.providerId,
    modelId: task.modelId,
  });
  return { taskId: created.id, kind };
}
