import { ensureExtensions } from "@/lib/extensions/loader";
import { getProvider } from "@/lib/extensions/registry";
import { runTool } from "@/lib/chat/tool-runner";
import { zodToJsonSchema } from "@/lib/schema/zod-json-schema";
import { logEvent, newTurnId, withTurnContext } from "@/lib/observability";
import { prisma } from "@/lib/db";
import type { ChatMessage, ToolCallRequest, ToolDefinition } from "@/lib/extensions/types";

import { precompute } from "./precompute";
import { createAgentProposal } from "./proposals";
import { autoFinalizeReport } from "./finalize";
import { buildTaskMessages } from "./prompts";
import { isReportTaskKind } from "./reports";
import { appendTaskEvent, failAgentTask, finishAgentTask, updateTaskProgress } from "./queue";
import { summarizeStepEvent } from "./task-events";
import { applyStepUsage, buildBudgetNotice, cacheWeightFor, computeBudgetState, emptyTaskStats } from "./budget";
import { pruneFullReadResults, type PruneCandidate } from "./context";
import { buildAgentTools, type AgentRunState } from "./tools";
import {
  FINISH_TOOL,
  isImplementedKind,
  parseBudget,
  parseTaskScope,
  type AgentToolContext,
  type TaskBudget,
  type TaskKind,
  type TaskScope,
  type TaskStats,
} from "./types";

/**
 * Agent 任务循环（docs/05-对话与Agent/Agent编排方案.md §5.3，A0）。
 *
 * 流程：预计算（确定性、不花 token）→ Provider 工具循环（预算参数化）
 * → 强制 finish_task 收尾 → 落库终态 + 事件。
 *
 * 三条与聊天循环的本质差异：
 *   - 步数/ token / 时限都来自任务预算，超了一律 failed + reason（不静默截断）；
 *   - 产出不写回复流，写的是任务行与（A1 起）待签收提案；
 *   - 没有 finish_task 就结束 = failed("missing_finish")，不把半成品当完成。
 */

/** 连续多少步"既没调工具也没收尾"就提前终止（防模型空转烧预算）。 */
const IDLE_LIMIT = 3;

/**
 * 执行一条任务（worker 抢占后调用）。
 *
 * 自包含：任何路径都以"写终态 + 打事件"收场，不向调用方抛错——
 * worker 的循环只负责抢占与睡眠。
 */
export async function runAgentTask(taskId: string): Promise<void> {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId } });
  if (!task || task.status !== "running") return;

  const kind = task.kind as TaskKind;
  const budget = parseBudget(task.budget, kind);
  const scope = parseTaskScope(task.scope);
  const startedAt = Date.now();
  const stats: TaskStats = emptyTaskStats();

  // 任务内所有事件带同一个 turnId（与聊天同一套排查方式，方案 §10）。
  await withTurnContext(
    { turnId: newTurnId(), providerId: task.providerId, model: task.modelId },
    () => execute(task, kind, budget, scope, startedAt, stats),
  );
}

async function execute(
  task: { id: string; ownerId: string; goal: string; providerId: string; modelId: string },
  kind: TaskKind,
  budget: TaskBudget,
  scope: TaskScope,
  startedAt: number,
  stats: TaskStats,
): Promise<void> {
  const state: AgentRunState = {};

  /**
   * 预算 / 超时 / 早期失败的软着陆（方案 §4.3 finalizeTask 统一收口）：
   *   - 有固定报告已入库（deliverable）或已有提案 → 部分完成；
   *   - 提案都已签收（pending=0）→ done，仍有待签收 → awaiting_review；
   *   - 完全零产出 → 照常 failed + reason，不粉饰完成度。
   */
  const finishPartial = async (reason: string): Promise<void> => {
    const ms = Date.now() - startedAt;
    const [proposals, pending] = await Promise.all([
      prisma.agentProposal.count({ where: { taskId: task.id } }),
      prisma.agentProposal.count({ where: { taskId: task.id, status: "pending" } }),
    ]);
    const deliverable = state.deliverable ?? null;
    const causedByBudget =
      reason === "timeout" || reason === "budget_tokens" || reason === "step_limit";
    const cause = causedByBudget ? "预算耗尽" : "提前收尾";
    const summary = deliverable
      ? `部分完成（${cause}：${reason}）：《${deliverable.title}》已入库，其余${
          isReportTaskKind(kind) ? "修复提案" : "内容提案"
        }未完成。`
      : `部分完成（${cause}：${reason}）：已产出 ${proposals} 条提案，其余待续。`;
    // 状态看「还有没有待签收」：跑动期间用户已签收完的话直接 done，不留幽灵任务。
    await finishAgentTask(task.id, pending > 0 ? "awaiting_review" : "done", {
      summary,
      proposals,
      stats: { ...stats, ms },
      partialReason: reason,
      ...(deliverable ? { deliverableDocId: deliverable.docId } : {}),
    });
    logEvent("agent.task.partial", {
      taskId: task.id.slice(0, 8),
      kind,
      reason,
      proposals,
      step: stats.steps,
      tokens: stats.tokens,
    });
  };

  /** 任何 kind 只要已有主产出（固定报告或提案）就不判失败（方案 §4.3）。 */
  const canSoftLand = async (): Promise<boolean> => {
    if (state.deliverable) return true;
    return (await prisma.agentProposal.count({ where: { taskId: task.id } })) > 0;
  };

  /** 统一终态收口：有产出软着陆为部分完成，零产出才失败。 */
  const finalize = async (reason: string): Promise<void> => {
    stats.ms = Date.now() - startedAt;
    if (await canSoftLand()) {
      await finishPartial(reason);
      return;
    }
    logEvent("agent.task.failed", {
      taskId: task.id.slice(0, 8),
      kind,
      reason,
      step: stats.steps,
      tokens: stats.tokens,
    });
    await failAgentTask(task.id, reason, {
      stats,
      ...(state.deliverable ? { deliverableDocId: state.deliverable.docId } : {}),
    });
  };

  if (!isImplementedKind(kind)) {
    await finalize("kind_not_implemented");
    return;
  }

  ensureExtensions();
  const provider = getProvider(task.providerId);
  if (!provider) {
    await finalize("provider_missing");
    return;
  }
  const models = (await Promise.resolve(provider.listModels())) ?? [];
  const model = models.find((m) => m.id === task.modelId);
  if (!model) {
    await finalize("model_missing");
    return;
  }

  const precomputed = await precompute(task.ownerId, scope, kind, budget);
  logEvent("agent.task.started", {
    taskId: task.id.slice(0, 8),
    kind,
    docs: precomputed.docs,
    steps0: budget.maxSteps,
  });

  /**
   * 确定性流水线（B4）：模型不支持工具时，lint_audit / daily_brief 的
   * 报告骨架已经由 precompute 生成——直接落成 new_doc 提案，不强行失败。
   * 其余 kind 没有确定性产物，照旧报 model_no_tools（不假装完成）。
   */
  if (model.supportsTools !== true) {
    if (!precomputed.report) {
      await finalize("model_no_tools");
      return;
    }
    const report = precomputed.report;
    let filed: Awaited<ReturnType<typeof autoFinalizeReport>>;
    try {
      filed = await autoFinalizeReport({
        ownerId: task.ownerId,
        taskId: task.id,
        taskKind: kind,
        source: "deterministic",
        draft: {
          title: report.title,
          content: report.content,
          tags: report.tags,
          docKind: report.docKind,
          sourceDocIds: report.sourceDocIds,
        },
      });
      if (filed.status === "skipped") {
        await createAgentProposal({
          taskId: task.id,
          ownerId: task.ownerId,
          kind: "new_doc",
          payload: {
            title: report.title,
            content: report.content,
            tags: report.tags,
            docKind: report.docKind,
            sourceDocIds: report.sourceDocIds,
          },
          rationale: report.rationale,
        });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await finalize(`proposal_error: ${message.slice(0, 120)}`);
      return;
    }
    const ms = Date.now() - startedAt;
    if (filed.status === "created") {
      await finishAgentTask(task.id, "done", {
        summary: `模型不支持工具，已按确定性骨架自动入库《${report.title}》。`,
        proposals: 0,
        stats: { ...stats, ms },
        deliverableDocId: filed.docId,
      });
      logEvent("agent.task.finished", {
        taskId: task.id.slice(0, 8),
        kind,
        proposals: 0,
        steps: 0,
        tokens: 0,
        ms,
        deterministic: true,
      });
      return;
    }
    await finishAgentTask(task.id, "awaiting_review", {
      summary: `模型不支持工具，已按确定性骨架生成《${report.title}》，等待签收。`,
      proposals: 1,
      stats: { ...stats, ms },
    });
    logEvent("agent.task.finished", {
      taskId: task.id.slice(0, 8),
      kind,
      proposals: 1,
      steps: 0,
      tokens: 0,
      ms,
      deterministic: true,
    });
    return;
  }

  const tools = buildAgentTools({ id: task.id, ownerId: task.ownerId, kind }, state);
  const defs: ToolDefinition[] = [...tools.values()].map((t) => ({
    name: t.name,
    description: t.description,
    parameters: zodToJsonSchema(t.parameters),
  }));
  const ctx: AgentToolContext = { ownerId: task.ownerId, taskId: task.id, taskKind: kind };
  let messages = buildTaskMessages({ kind, goal: task.goal, scope }, precomputed.text);
  const cacheWeight = cacheWeightFor(task.providerId);
  /** 本次任务里 read_doc mode=full 的工具结果（步间裁剪候选）。 */
  const fullReadCandidates: PruneCandidate[] = [];
  let warnedBaseLimit = false;

  let idle = 0;
  /** 已注入的预算水位（单调只升）：提示只注入一次，且放消息尾部保住前缀缓存（方案 §4.6）。 */
  let announcedLevel: "ok" | "warn" | "wrapup" = "ok";
  for (let step = 1; step <= budget.maxSteps; step += 1) {
    const remaining = budget.timeoutMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      await finalize("timeout");
      return;
    }

    // 软预算：调用模型**之前**判定水位，超限越早越软（方案 §4.3）。
    const budgetState = computeBudgetState(stats, budget);
    if (budgetState.level === "exhausted") {
      await finalize("budget_tokens");
      return;
    }
    if (budgetState.level === "warn" && announcedLevel === "ok") {
      announcedLevel = "warn";
      logEvent("agent.budget.warn", {
        taskId: task.id.slice(0, 8),
        kind,
        step,
        tokens: stats.tokens,
        remaining: budgetState.remaining,
        ratio: Math.round(budgetState.ratio * 100) / 100,
      });
      messages = [...messages, { role: "user", content: buildBudgetNotice("warn", budgetState) }];
    } else if (budgetState.level === "wrapup" && announcedLevel !== "wrapup") {
      announcedLevel = "wrapup";
      // 收尾阶段：工具层直接拒绝高消耗的 read_doc mode=full（tools.ts 读 state.wrapUp）。
      state.wrapUp = true;
      logEvent("agent.budget.soft_limit", {
        taskId: task.id.slice(0, 8),
        kind,
        step,
        tokens: stats.tokens,
        remaining: budgetState.remaining,
        ratio: Math.round(budgetState.ratio * 100) / 100,
      });
      messages = [...messages, { role: "user", content: buildBudgetNotice("wrapup", budgetState) }];
    }

    // 上下文治理（方案 §4.5 第二层）：步前确定性裁剪较早的全文读取结果。
    const prune = pruneFullReadResults({
      messages,
      toolDefs: defs,
      maxContextTokens: budget.maxContextTokens,
      candidates: fullReadCandidates,
    });
    if (prune.omitted > 0 || (prune.skipped === "base_exceeds_limit" && !warnedBaseLimit)) {
      if (prune.skipped === "base_exceeds_limit") warnedBaseLimit = true;
      messages = prune.messages;
      const prunedIds = new Set(prune.prunedToolCallIds);
      for (const c of fullReadCandidates) {
        if (c.message.toolCallId && prunedIds.has(c.message.toolCallId)) c.pruned = true;
      }
      logEvent("agent.context.pruned", {
        taskId: task.id.slice(0, 8),
        kind,
        step,
        omitted: prune.omitted,
        saved: prune.savedTokens,
        before: prune.before,
        after: prune.after,
        ...(prune.skipped ? { skipped: prune.skipped } : {}),
      });
    }

    let text = "";
    const calls: ToolCallRequest[] = [];
    // 本步 usage 快照（供应商在收尾帧一次性给出，多帧时取最新快照，不重复累加）。
    let stepUsage: { inputTokens?: number; cachedTokens?: number; outputTokens?: number } = {};
    try {
      const stream = await provider.streamChat({
        model: task.modelId,
        messages,
        tools: defs,
        // 单步输出上限（方案 §4.1）：透传 provider 的 max_tokens。
        maxTokens: budget.maxCompletionTokens,
        // 超时信号下到 Provider（fetch 层），挂住的请求在时限内自己断。
        signal: AbortSignal.timeout(remaining),
      });
      for await (const chunk of stream) {
        if (chunk.delta) text += chunk.delta;
        if (chunk.usage) {
          stepUsage = {
            inputTokens: chunk.usage.inputTokens ?? 0,
            cachedTokens: chunk.usage.cachedTokens ?? 0,
            outputTokens: chunk.usage.outputTokens ?? 0,
          };
        }
        if (chunk.toolCall) calls.push(chunk.toolCall);
      }
    } catch (e) {
      const isTimeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      if (isTimeout) {
        await finalize("timeout");
        return;
      }
      const message = e instanceof Error ? e.message : String(e);
      await finalize(`provider_error: ${message.slice(0, 120)}`);
      return;
    }

    stats.steps = step;
    const stepBillable = applyStepUsage(stats, stepUsage, cacheWeight);
    logEvent("agent.step", {
      taskId: task.id.slice(0, 8),
      step,
      tool: calls.map((c) => c.name).join(",") || "(none)",
      tokens: stats.tokens,
    });
    logEvent("agent.step.usage", {
      taskId: task.id.slice(0, 8),
      kind,
      step,
      input: stepUsage.inputTokens ?? 0,
      cached: stepUsage.cachedTokens ?? 0,
      output: stepUsage.outputTokens ?? 0,
      billable: stepBillable,
      total: stats.tokens,
    });
    // 进度落库（任务台轮询用）：每一步一行，不随 token 刷。
    await updateTaskProgress(task.id, { ...stats, ms: Date.now() - startedAt });
    // 步骤时间线（对话任务卡用）：只记步号与动作摘要，不记入参与正文。
    await appendTaskEvent(
      task.id,
      "step",
      summarizeStepEvent(
        step,
        calls.map((call) => call.name),
      ),
    );

    if (calls.length === 0) {
      // 只说不动手：给模型连续几次机会后提前终止（不烧穿预算）。
      idle += 1;
      if (idle >= IDLE_LIMIT) {
        await finalize("idle_no_tools");
        return;
      }
      messages = [...messages, { role: "assistant", content: text }];
      continue;
    }
    idle = 0;

    const toolMessages: ChatMessage[] = [];
    let finished = false;
    for (const call of calls) {
      // 任务工具表是闭包构造的子集；校验 / 自愈 / 事件与聊天工具同一执行器。
      const result = await runTool(call, ctx, (name) => tools.get(name));
      if (call.name === FINISH_TOOL && state.finish) finished = true;
      if ("text" in result) {
        const toolMessage: ChatMessage = { role: "tool", content: result.text, toolCallId: call.id };
        toolMessages.push(toolMessage);
        if (call.name === "read_doc") {
          const args = call.args as { docId?: string; mode?: string } | undefined;
          const docId = args?.docId;
          if (
            args?.mode === "full" &&
            docId &&
            result.text.includes("<<<DOC") &&
            state.readBudget?.docs[docId]
          ) {
            fullReadCandidates.push({
              message: toolMessage,
              docId,
              title: state.readBudget.docs[docId].title,
            });
          }
        }
      }
    }
    if (finished) {
      const ms = Date.now() - startedAt;
      const summary = state.finish!.summary;
      // 有提案 → awaiting_review（任务台待签收）；没有 → done（A0 的 custom 走这条路）。
      // 判定用「还有没有待签收」：模型调用期间用户可能已把提案签收完，此时直接 done。
      const [proposals, pending] = await Promise.all([
        prisma.agentProposal.count({ where: { taskId: task.id } }),
        prisma.agentProposal.count({ where: { taskId: task.id, status: "pending" } }),
      ]);
      const status = pending > 0 ? "awaiting_review" : "done";
      await finishAgentTask(task.id, status, {
        summary,
        proposals,
        stats: { ...stats, ms },
        ...(state.deliverable ? { deliverableDocId: state.deliverable.docId } : {}),
      });
      logEvent("agent.task.finished", {
        taskId: task.id.slice(0, 8),
        kind,
        proposals,
        steps: stats.steps,
        tokens: stats.tokens,
        ms,
      });
      return;
    }
    messages = [...messages, { role: "assistant", content: text, toolCalls: calls }, ...toolMessages];
  }

  await finalize("step_limit");
}
