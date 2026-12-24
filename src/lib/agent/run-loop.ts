import type { getProvider } from "@/lib/extensions/registry";
import type { ChatMessage, ToolCallRequest, ToolDefinition } from "@/lib/extensions/types";
import { logEvent } from "@/lib/observability";

import { applyStepUsage } from "./budget";
import type { TaskKind, TaskStats } from "./types";

type AgentProvider = NonNullable<ReturnType<typeof getProvider>>;

/**
 * 任务循环的单步模型调用（评估 P1-3 / 批 2 从 runner.ts 拆出）。
 *
 * 只负责：调 provider.streamChat（带超时信号）→ 收集文本 / 工具调用 / usage →
 * 累加计费 token → 写 `agent.step` 与 `agent.step.usage` 事件。
 * 预算水位判定在外层 run-policy，消息循环与工具分派在 runner。
 */

export interface ModelStepInput {
  provider: AgentProvider;
  modelId: string;
  messages: ChatMessage[];
  toolDefs: ToolDefinition[];
  remainingMs: number;
  maxCompletionTokens: number;
  cacheWeight: number;
  stats: TaskStats;
  step: number;
  taskId: string;
  kind: TaskKind;
}

export type ModelStepResult =
  | { ok: true; text: string; calls: ToolCallRequest[] }
  | { ok: false; reason: string };

export async function runModelStep(input: ModelStepInput): Promise<ModelStepResult> {
  const {
    provider,
    modelId,
    messages,
    toolDefs,
    remainingMs,
    maxCompletionTokens,
    cacheWeight,
    stats,
    step,
    taskId,
    kind,
  } = input;

  let text = "";
  const calls: ToolCallRequest[] = [];
  // 本步 usage 快照（供应商在收尾帧一次性给出，多帧时取最新快照，不重复累加）。
  let stepUsage: { inputTokens?: number; cachedTokens?: number; outputTokens?: number } = {};
  try {
    const stream = await provider.streamChat({
      model: modelId,
      messages,
      tools: toolDefs,
      // 单步输出上限（方案 §4.1）：透传 provider 的 max_tokens。
      maxTokens: maxCompletionTokens,
      // 超时信号下到 Provider（fetch 层），挂住的请求在时限内自己断。
      signal: AbortSignal.timeout(remainingMs),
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
    if (isTimeout) return { ok: false, reason: "timeout" };
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: `provider_error: ${message.slice(0, 120)}` };
  }

  stats.steps = step;
  const stepBillable = applyStepUsage(stats, stepUsage, cacheWeight);
  logEvent("agent.step", {
    taskId: taskId.slice(0, 8),
    step,
    tool: calls.map((c) => c.name).join(",") || "(none)",
    tokens: stats.tokens,
  });
  logEvent("agent.step.usage", {
    taskId: taskId.slice(0, 8),
    kind,
    step,
    input: stepUsage.inputTokens ?? 0,
    cached: stepUsage.cachedTokens ?? 0,
    output: stepUsage.outputTokens ?? 0,
    billable: stepBillable,
    total: stats.tokens,
  });
  return { ok: true, text, calls };
}
