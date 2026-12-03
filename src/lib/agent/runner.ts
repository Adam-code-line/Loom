import { ensureExtensions } from "@/lib/extensions/loader";
import { getProvider } from "@/lib/extensions/registry";
import { runTool } from "@/lib/chat/tool-runner";
import { zodToJsonSchema } from "@/lib/schema/zod-json-schema";
import { logEvent, newTurnId, withTurnContext } from "@/lib/observability";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { prisma } from "@/lib/db";
import type { ChatMessage, ToolCallRequest, ToolDefinition } from "@/lib/extensions/types";

import { buildTaskMessages } from "./prompts";
import { failAgentTask, finishAgentTask, updateTaskProgress } from "./queue";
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
 * Agent 任务循环（docs/Agent编排方案.md §5.3，A0）。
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
  const stats: TaskStats = { steps: 0, tokens: 0, ms: 0 };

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
  const fail = async (reason: string): Promise<void> => {
    stats.ms = Date.now() - startedAt;
    logEvent("agent.task.failed", {
      taskId: task.id.slice(0, 8),
      kind,
      reason,
      step: stats.steps,
      tokens: stats.tokens,
    });
    await failAgentTask(task.id, reason, { stats });
  };

  if (!isImplementedKind(kind)) {
    await fail("kind_not_implemented");
    return;
  }

  ensureExtensions();
  const provider = getProvider(task.providerId);
  if (!provider) {
    await fail("provider_missing");
    return;
  }
  const models = (await Promise.resolve(provider.listModels())) ?? [];
  const model = models.find((m) => m.id === task.modelId);
  if (!model) {
    await fail("model_missing");
    return;
  }
  if (model.supportsTools !== true) {
    await fail("model_no_tools");
    return;
  }

  const precomputed = await precompute(task.ownerId, scope, kind, budget);
  logEvent("agent.task.started", {
    taskId: task.id.slice(0, 8),
    kind,
    docs: precomputed.docs,
    steps0: budget.maxSteps,
  });

  const state: AgentRunState = {};
  const tools = buildAgentTools({ id: task.id, ownerId: task.ownerId, kind }, state);
  const defs: ToolDefinition[] = [...tools.values()].map((t) => ({
    name: t.name,
    description: t.description,
    parameters: zodToJsonSchema(t.parameters),
  }));
  const ctx: AgentToolContext = { ownerId: task.ownerId, taskId: task.id, taskKind: kind };
  let messages = buildTaskMessages({ kind, goal: task.goal, scope }, precomputed.text);

  let idle = 0;
  for (let step = 1; step <= budget.maxSteps; step += 1) {
    const remaining = budget.timeoutMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      await fail("timeout");
      return;
    }

    let text = "";
    const calls: ToolCallRequest[] = [];
    try {
      const stream = await provider.streamChat({
        model: task.modelId,
        messages,
        tools: defs,
        // 超时信号下到 Provider（fetch 层），挂住的请求在时限内自己断。
        signal: AbortSignal.timeout(remaining),
      });
      for await (const chunk of stream) {
        if (chunk.delta) text += chunk.delta;
        if (chunk.usage) {
          stats.tokens += (chunk.usage.inputTokens ?? 0) + (chunk.usage.outputTokens ?? 0);
        }
        if (chunk.toolCall) calls.push(chunk.toolCall);
      }
    } catch (e) {
      const isTimeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      const message = e instanceof Error ? e.message : String(e);
      await fail(isTimeout ? "timeout" : `provider_error: ${message.slice(0, 120)}`);
      return;
    }

    stats.steps = step;
    logEvent("agent.step", {
      taskId: task.id.slice(0, 8),
      step,
      tool: calls.map((c) => c.name).join(",") || "(none)",
      tokens: stats.tokens,
    });
    // 进度落库（任务台轮询用）：每一步一行，不随 token 刷。
    await updateTaskProgress(task.id, { ...stats, ms: Date.now() - startedAt });

    if (stats.tokens > budget.maxTokens) {
      await fail("budget_tokens");
      return;
    }

    if (calls.length === 0) {
      // 只说不动手：给模型连续几次机会后提前终止（不烧穿预算）。
      idle += 1;
      if (idle >= IDLE_LIMIT) {
        await fail("idle_no_tools");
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
        toolMessages.push({ role: "tool", content: result.text, toolCallId: call.id });
      }
    }
    if (finished) {
      const ms = Date.now() - startedAt;
      const summary = state.finish!.summary;
      // 有提案 → awaiting_review（任务台待签收）；没有 → done（A0 的 custom 走这条路）。
      const proposals = await prisma.agentProposal.count({
        where: { taskId: task.id },
      });
      const status = proposals > 0 ? "awaiting_review" : "done";
      await finishAgentTask(task.id, status, { summary, proposals, stats: { ...stats, ms } });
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

  await fail("step_limit");
}

/** 预计算（确定性，不花 token）：库内概况进提示词，规模决定任务可行性。 */
async function precompute(
  ownerId: string,
  scope: TaskScope,
  kind: TaskKind,
  budget: TaskBudget,
): Promise<{ docs: number; text: string }> {
  const visibility = await loadVisibility(ownerId);
  const visible = docVisibleWhere(visibility, "view");

  if (kind === "inbox_triage") {
    // 收件箱整理：草稿清单 + 目录清单（模型没工具查目录，folderId 从这里选）。
    const [inboxDocs, folderRows] = await Promise.all([
      prisma.document.findMany({
        where: {
          AND: [
            visible,
            { inbox: true },
            ...(scope.folderId ? [{ folderId: scope.folderId }] : []),
          ],
        },
        orderBy: { updatedAt: "desc" },
        take: budget.maxDocs,
        select: {
          id: true,
          title: true,
          summary: true,
          aiTags: true,
          tags: true,
          docKind: true,
          updatedAt: true,
        },
      }),
      prisma.folder.findMany({
        where: { ownerId },
        select: { id: true, name: true, parentId: true },
        take: 50,
      }),
    ]);

    const lines: string[] = [];
    if (inboxDocs.length === 0) {
      lines.push(
        "【收件箱清单】收件箱里没有草稿（inbox=0）。没有可整理的内容：直接 finish_task 如实说明，不要编造提案。",
      );
    } else {
      lines.push(
        `【收件箱清单】共 ${inboxDocs.length} 篇（按最近更新，最多处理 ${budget.maxDocs} 篇）`,
        "docId | 标题 | 更新时间 | 类型 | 人工标签 | AI 标签 | 摘要",
        ...inboxDocs.map((d) => {
          const aiTags = parseTags(d.aiTags).join(",") || "—";
          const tags = parseTags(d.tags).join(",") || "—";
          const summary = d.summary ? d.summary.replace(/\s+/g, " ").slice(0, 120) : "（暂无摘要）";
          return `${d.id} | ${d.title} | ${d.updatedAt.toISOString().slice(0, 10)} | ${
            d.docKind || "未分类"
          } | ${tags} | ${aiTags} | ${summary}`;
        }),
      );
    }

    if (folderRows.length === 0) {
      lines.push("", "【可选目录】库里还没有目录；不要提移动提案（除非建议移回根目录 null）。");
    } else {
      const byId = new Map(folderRows.map((f) => [f.id, f]));
      const pathOf = (id: string): string => {
        const parts: string[] = [];
        const seen = new Set<string>();
        let cursor = byId.get(id);
        while (cursor && !seen.has(cursor.id)) {
          seen.add(cursor.id);
          parts.unshift(cursor.name);
          cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
        }
        return parts.join("/");
      };
      lines.push(
        "",
        "【可选目录】（propose_move 的 folderId 只能从此清单选；移回根目录传 null）",
        ...folderRows.map((f) => `${f.id} | ${pathOf(f.id)}`),
      );
    }
    return { docs: inboxDocs.length, text: lines.join("\n") };
  }

  const [total, inbox] = await Promise.all([
    prisma.document.count({
      where: { AND: [visible, ...(scope.inboxOnly ? [{ inbox: true }] : [])] },
    }),
    prisma.document.count({ where: { AND: [visible, { inbox: true }] } }),
  ]);
  const lines = [`可见文档总数：${total}`, `其中收件箱草稿：${inbox}`];
  if (scope.tag) lines.push(`作用域标签：${scope.tag}`);
  if (scope.folderId) lines.push(`作用域目录：${scope.folderId}`);
  return { docs: total, text: lines.join("\n") };
}

/** 草稿行的 JSON 数组列（tags / aiTags）安全解析。 */
function parseTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
