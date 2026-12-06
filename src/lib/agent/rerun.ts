import { prisma } from "@/lib/db";

import { createAgentTask } from "./queue";
import { ReviewError } from "./review";
import { parseBudget, parseTaskScope, type TaskKind } from "./types";

/**
 * 基于一条提案「重跑」它的来源任务（docs/Agent编排优化建议.md §3.4，B2）。
 *
 * 场景：提案因 baseUpdatedAt 变化变成 stale——用户不想手动重建任务，
 * 点一下就用**同 kind / 目标 / 作用域 / 预算 / 模型**再跑一次。
 *
 * 不修改旧提案：stale 是合法的历史（它确实过期了），新任务产出新提案，
 * 旧的留给清理策略。这样审计链清楚：过期 → 重跑 → 新提案签收。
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
