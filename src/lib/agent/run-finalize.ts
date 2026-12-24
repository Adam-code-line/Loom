import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

import { failAgentTask, finishAgentTask } from "./queue";
import { isReportTaskKind } from "./reports";
import type { RunLedger } from "./run-context";
import type { TaskKind, TaskStats } from "./types";

/**
 * 任务终态收口（评估 P1-3 / 批 2 从 runner.ts 拆出）。
 *
 * 统一收口三类终态路径：
 *   - `finishPartial`：预算 / 超时 / 早期失败前的软着陆（有交付物或提案 → 部分完成）；
 *   - `finalize`：有产出软着陆，零产出才 failed + reason；
 *   - `finishSuccess` / `finishDeterministic`：正常收尾与确定性骨架收尾。
 *
 * runner 只负责流程编排，不再内嵌终态判断与任务行写入。
 */

export interface RunFinalizerInput {
  taskId: string;
  kind: TaskKind;
  ledger: RunLedger;
  stats: TaskStats;
  startedAt: number;
}

export interface RunFinalizer {
  finishPartial(reason: string): Promise<void>;
  canSoftLand(): Promise<boolean>;
  finalize(reason: string): Promise<void>;
  finishSuccess(summary: string): Promise<void>;
  finishDeterministic(input: {
    status: "done" | "awaiting_review";
    summary: string;
    proposals: number;
    deliverableDocId?: string;
  }): Promise<void>;
}

export function createRunFinalizer(input: RunFinalizerInput): RunFinalizer {
  const { taskId, kind, ledger, stats, startedAt } = input;

  /**
   * 预算 / 超时 / 早期失败的软着陆（方案 §4.3 finalizeTask 统一收口）：
   *   - 有固定报告已入库（deliverable）或已有提案 → 部分完成；
   *   - 提案都已签收（pending=0）→ done，仍有待签收 → awaiting_review；
   *   - 完全零产出 → 照常 failed + reason，不粉饰完成度。
   */
  const finishPartial = async (reason: string): Promise<void> => {
    const ms = Date.now() - startedAt;
    const [proposals, pending] = await Promise.all([
      prisma.agentProposal.count({ where: { taskId } }),
      prisma.agentProposal.count({ where: { taskId, status: "pending" } }),
    ]);
    const deliverable = ledger.deliverable ?? null;
    const causedByBudget =
      reason === "timeout" || reason === "budget_tokens" || reason === "step_limit";
    const cause = causedByBudget ? "预算耗尽" : "提前收尾";
    const summary = deliverable
      ? `部分完成（${cause}：${reason}）：《${deliverable.title}》已入库，其余${
          isReportTaskKind(kind) ? "修复提案" : "内容提案"
        }未完成。`
      : `部分完成（${cause}：${reason}）：已产出 ${proposals} 条提案，其余待续。`;
    // 状态看「还有没有待签收」：跑动期间用户已签收完的话直接 done，不留幽灵任务。
    await finishAgentTask(taskId, pending > 0 ? "awaiting_review" : "done", {
      summary,
      proposals,
      stats: { ...stats, ms },
      partialReason: reason,
      ...(deliverable ? { deliverableDocId: deliverable.docId } : {}),
    });
    logEvent("agent.task.partial", {
      taskId: taskId.slice(0, 8),
      kind,
      reason,
      proposals,
      step: stats.steps,
      tokens: stats.tokens,
    });
  };

  /** 任何 kind 只要已有主产出（固定报告或提案）就不判失败（方案 §4.3）。 */
  const canSoftLand = async (): Promise<boolean> => {
    if (ledger.deliverable) return true;
    return (await prisma.agentProposal.count({ where: { taskId } })) > 0;
  };

  /** 统一终态收口：有产出软着陆为部分完成，零产出才失败。 */
  const finalize = async (reason: string): Promise<void> => {
    stats.ms = Date.now() - startedAt;
    if (await canSoftLand()) {
      await finishPartial(reason);
      return;
    }
    logEvent("agent.task.failed", {
      taskId: taskId.slice(0, 8),
      kind,
      reason,
      step: stats.steps,
      tokens: stats.tokens,
    });
    await failAgentTask(taskId, reason, {
      stats,
      ...(ledger.deliverable ? { deliverableDocId: ledger.deliverable.docId } : {}),
    });
  };

  /**
   * finish_task 正常收尾：有提案 → awaiting_review（任务台待签收）；没有 → done。
   * 判定用「还有没有待签收」：模型调用期间用户可能已把提案签收完，此时直接 done。
   */
  const finishSuccess = async (summary: string): Promise<void> => {
    const ms = Date.now() - startedAt;
    const [proposals, pending] = await Promise.all([
      prisma.agentProposal.count({ where: { taskId } }),
      prisma.agentProposal.count({ where: { taskId, status: "pending" } }),
    ]);
    const status = pending > 0 ? "awaiting_review" : "done";
    await finishAgentTask(taskId, status, {
      summary,
      proposals,
      stats: { ...stats, ms },
      ...(ledger.deliverable ? { deliverableDocId: ledger.deliverable.docId } : {}),
    });
    logEvent("agent.task.finished", {
      taskId: taskId.slice(0, 8),
      kind,
      proposals,
      steps: stats.steps,
      tokens: stats.tokens,
      ms,
    });
  };

  /** 确定性骨架（模型不支持工具）收尾。 */
  const finishDeterministic: RunFinalizer["finishDeterministic"] = async (opts) => {
    const ms = Date.now() - startedAt;
    await finishAgentTask(taskId, opts.status, {
      summary: opts.summary,
      proposals: opts.proposals,
      stats: { ...stats, ms },
      ...(opts.deliverableDocId ? { deliverableDocId: opts.deliverableDocId } : {}),
    });
    logEvent("agent.task.finished", {
      taskId: taskId.slice(0, 8),
      kind,
      proposals: opts.proposals,
      steps: 0,
      tokens: 0,
      ms,
      deterministic: true,
    });
  };

  return { finishPartial, canSoftLand, finalize, finishSuccess, finishDeterministic };
}
