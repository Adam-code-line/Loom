import { ensureExtensions } from "@/lib/extensions/loader";
import { getProvider } from "@/lib/extensions/registry";
import { runTool } from "@/lib/chat/tool-runner";
import { zodToJsonSchema } from "@/lib/schema/zod-json-schema";
import { logEvent, newTurnId, withTurnContext } from "@/lib/observability";
import { prisma } from "@/lib/db";
import type { ChatMessage, ToolDefinition } from "@/lib/extensions/types";
import { getAgentPrefs } from "@/lib/preferences/server";

import { precompute } from "./precompute";
import { createAgentProposal } from "./proposals";
import { autoFinalizeReport } from "./finalize";
import { buildTaskMessages } from "./prompts";
import { appendTaskEvent, updateTaskProgress } from "./queue";
import { summarizeStepEvent } from "./task-events";
import { buildBudgetNotice, cacheWeightFor, emptyTaskStats } from "./budget";
import { pruneFullReadResults, type PruneCandidate } from "./context";
import { buildAgentTools } from "./tools";
import { createRunLedger, type ReadPolicy, type RunContext } from "./run-context";
import { IDLE_LIMIT, createReadPolicy, planBudgetStep } from "./run-policy";
import { runModelStep } from "./run-loop";
import { createRunFinalizer } from "./run-finalize";
import { cancelRunningTask, isTaskCancelRequested } from "./task-machine";
import {
  FINISH_TOOL,
  isImplementedKind,
  parseBudget,
  parseTaskScope,
  type AgentToolContext,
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
 * 本文件只做编排；拆分后的协作模块（评估 P1-3 / 批 2）：
 *   - `run-context.ts`：只读 RunContext + 可变 RunLedger + ReadPolicy 接口；
 *   - `run-policy.ts`：预算水位判定（planBudgetStep）、收尾切换、读门控；
 *   - `run-loop.ts`：单步模型调用（streamChat + usage + step 事件）；
 *   - `run-finalize.ts`：终态收口（软着陆 / 失败 / 正常收尾）。
 */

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
  const stats: TaskStats = emptyTaskStats();
  const ctx: RunContext = {
    id: task.id,
    ownerId: task.ownerId,
    kind,
    goal: task.goal,
    providerId: task.providerId,
    modelId: task.modelId,
    scope,
    budget,
  };

  // 任务内所有事件带同一个 turnId（与聊天同一套排查方式，方案 §10）。
  await withTurnContext(
    { turnId: newTurnId(), providerId: task.providerId, model: task.modelId },
    () => execute(ctx, stats, Date.now()),
  );
}

async function execute(
  ctx: RunContext,
  stats: TaskStats,
  startedAt: number,
): Promise<void> {
  const { kind, budget, scope } = ctx;
  const ledger = createRunLedger();
  const finalizer = createRunFinalizer({
    taskId: ctx.id,
    kind,
    ledger,
    stats,
    startedAt,
  });

  if (!isImplementedKind(kind)) {
    await finalizer.finalize("kind_not_implemented");
    return;
  }

  // 协作式取消（批 3）：抢占后、动手前先看有没有取消请求（用户可能连点取消）。
  if (await isTaskCancelRequested(ctx.id)) {
    await cancelRunningTask(ctx.id);
    return;
  }

  ensureExtensions();
  const provider = getProvider(ctx.providerId);
  if (!provider) {
    await finalizer.finalize("provider_missing");
    return;
  }
  const models = (await Promise.resolve(provider.listModels())) ?? [];
  const model = models.find((m) => m.id === ctx.modelId);
  if (!model) {
    await finalizer.finalize("model_missing");
    return;
  }

  const precomputed = await precompute(ctx.ownerId, scope, kind, budget, { taskId: ctx.id });
  logEvent("agent.task.started", {
    taskId: ctx.id.slice(0, 8),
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
      await finalizer.finalize("model_no_tools");
      return;
    }
    const report = precomputed.report;
    let filed: Awaited<ReturnType<typeof autoFinalizeReport>>;
    try {
      filed = await autoFinalizeReport({
        ownerId: ctx.ownerId,
        taskId: ctx.id,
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
          taskId: ctx.id,
          ownerId: ctx.ownerId,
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
      await finalizer.finalize(`proposal_error: ${message.slice(0, 120)}`);
      return;
    }
    if (filed.status === "created") {
      await finalizer.finishDeterministic({
        status: "done",
        summary: `模型不支持工具，已按确定性骨架自动入库《${report.title}》。`,
        proposals: 0,
        deliverableDocId: filed.docId,
      });
      return;
    }
    await finalizer.finishDeterministic({
      status: "awaiting_review",
      summary: `模型不支持工具，已按确定性骨架生成《${report.title}》，等待签收。`,
      proposals: 1,
    });
    return;
  }

  // 读工具依赖的预算门控（wrap-up 后禁止全文读取），与 ledger.wrapUp 同源。
  const readPolicy: ReadPolicy = createReadPolicy(ledger);
  const tools = buildAgentTools(ctx, ledger, readPolicy);
  const defs: ToolDefinition[] = [...tools.values()].map((t) => ({
    name: t.name,
    description: t.description,
    parameters: zodToJsonSchema(t.parameters),
  }));
  const toolCtx: AgentToolContext = { ownerId: ctx.ownerId, taskId: ctx.id, taskKind: kind };
  // 产出偏好（批 4-B）：只影响提示词（简报长度 / 语气 / 标签语言 / 是否建议移动）。
  const agentPrefs = await getAgentPrefs(ctx.ownerId);
  let messages = buildTaskMessages(
    { kind, goal: ctx.goal, scope },
    precomputed.text,
    agentPrefs.writing,
  );
  const cacheWeight = cacheWeightFor(ctx.providerId);
  /** 本次任务里 read_doc mode=full 的工具结果（步间裁剪候选）。 */
  const fullReadCandidates: PruneCandidate[] = [];
  let warnedBaseLimit = false;

  let idle = 0;
  /** 已注入的预算水位（单调只升）：提示只注入一次，且放消息尾部保住前缀缓存（方案 §4.6）。 */
  let announcedLevel: "ok" | "warn" | "wrapup" = "ok";
  for (let step = 1; step <= budget.maxSteps; step += 1) {
    // 协作式取消（批 3）：请求取消后在本步之前退出；已产提案与时间线都保留。
    if (await isTaskCancelRequested(ctx.id)) {
      await cancelRunningTask(ctx.id);
      return;
    }
    const remaining = budget.timeoutMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      await finalizer.finalize("timeout");
      return;
    }

    // 软预算：调用模型**之前**判定水位，超限越早越软（方案 §4.3）。
    const budgetPlan = planBudgetStep(stats, budget, announcedLevel);
    if (budgetPlan.exhausted) {
      await finalizer.finalize("budget_tokens");
      return;
    }
    const announce = budgetPlan.announcement;
    if (announce) {
      announcedLevel = announce.level;
      if (announce.wrapUp) {
        // 收尾阶段：读工具通过 readPolicy.canFullRead() 直接拒绝 mode=full。
        ledger.wrapUp = true;
      }
      logEvent(
        announce.level === "warn" ? "agent.budget.warn" : "agent.budget.soft_limit",
        {
          taskId: ctx.id.slice(0, 8),
          kind,
          step,
          tokens: stats.tokens,
          remaining: announce.state.remaining,
          ratio: Math.round(announce.state.ratio * 100) / 100,
        },
      );
      messages = [
        ...messages,
        { role: "user", content: buildBudgetNotice(announce.level, announce.state) },
      ];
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
        taskId: ctx.id.slice(0, 8),
        kind,
        step,
        omitted: prune.omitted,
        saved: prune.savedTokens,
        before: prune.before,
        after: prune.after,
        ...(prune.skipped ? { skipped: prune.skipped } : {}),
      });
    }

    const stepResult = await runModelStep({
      provider,
      modelId: ctx.modelId,
      messages,
      toolDefs: defs,
      remainingMs: remaining,
      maxCompletionTokens: budget.maxCompletionTokens,
      cacheWeight,
      stats,
      step,
      taskId: ctx.id,
      kind,
    });
    if (!stepResult.ok) {
      await finalizer.finalize(stepResult.reason);
      return;
    }
    const { text, calls, reasoning } = stepResult;

    // 进度落库（任务台轮询用）：每一步一行，不随 token 刷。
    await updateTaskProgress(ctx.id, { ...stats, ms: Date.now() - startedAt });
    // 步骤时间线（对话任务卡用）：只记步号与动作摘要，不记入参与正文。
    await appendTaskEvent(
      ctx.id,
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
        await finalizer.finalize("idle_no_tools");
        return;
      }
      // 只说话不调工具的中间轮也要带回思维链：请求一直带 tools，上游会校验
      // 之前所有 assistant 消息的 reasoning_content（缺了 400）。
      messages = [...messages, { role: "assistant", content: text, reasoning }];
      continue;
    }
    idle = 0;

    const toolMessages: ChatMessage[] = [];
    let finished = false;
    for (const call of calls) {
      // 任务工具表是闭包构造的子集；校验 / 自愈 / 事件与聊天工具同一执行器。
      const result = await runTool(call, toolCtx, (name) => tools.get(name));
      if (call.name === FINISH_TOOL && ledger.finish) finished = true;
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
            ledger.readBudget.docs[docId]
          ) {
            fullReadCandidates.push({
              message: toolMessage,
              docId,
              title: ledger.readBudget.docs[docId].title,
            });
          }
        }
      }
    }
    if (finished) {
      await finalizer.finishSuccess(ledger.finish!.summary);
      return;
    }
    // 带工具调用的 assistant 消息要原样带回本步思维链：DeepSeek thinking mode
    // 缺 `reasoning_content` 会在下一轮直接 400（见 ChatMessage.reasoning）。
    messages = [
      ...messages,
      { role: "assistant", content: text, toolCalls: calls, reasoning },
      ...toolMessages,
    ];
  }

  await finalizer.finalize("step_limit");
}
