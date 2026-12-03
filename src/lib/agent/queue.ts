import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

import { checkAgentModel, resolveAgentModel } from "./model";
import {
  DEFAULT_BUDGETS,
  isLeaseExpired,
  isTaskKind,
  parseBudget,
  type TaskBudget,
  type TaskKind,
  type TaskOutput,
  type TaskScope,
  type TaskStats,
  type TaskTrigger,
} from "./types";

/**
 * Agent 任务队列（docs/Agent编排方案.md §5.2，A0）。
 *
 * 队列就是 AgentTask 表本身，不引 pg-boss / Redis：
 *   - 抢占用"findFirst + updateMany where status=queued"的乐观更新——
 *     单机自托管完全够用；多 worker 时再换 `FOR UPDATE SKIP LOCKED`
 *     （PostgreSQL 原生队列，零依赖，见方案 §5.2）；
 *   - 同一 owner 的任务串行（DB 里查 running + 调用方传入的内存忙集），
 *     避免两个任务同时写同一篇文档的提案；
 *   - 租约：worker 崩溃/被杀后，startedAt 超时（预算 + 余量）的 running 行
 *     收回 queued，宁可重跑一次，也不让任务永远卡死。
 */

export interface CreateAgentTaskInput {
  ownerId: string;
  kind: TaskKind;
  goal: string;
  scope?: TaskScope;
  /** 覆盖默认预算的部分字段（A1 的任务台按 kind 传默认值）。 */
  budget?: Partial<TaskBudget>;
  trigger?: TaskTrigger;
  /** 显式指定模型；不传则走 resolveAgentModel() 的默认优先级。 */
  providerId?: string;
  modelId?: string;
}

/** 建任务。模型可用性在此校验（服务端唯一可信的入口）。 */
export async function createAgentTask(input: CreateAgentTaskInput) {
  if (!isTaskKind(input.kind)) {
    throw new Error(`未知任务类型：${input.kind}`);
  }
  const goal = input.goal.trim();
  if (!goal) throw new Error("任务目标不能为空");
  if (goal.length > 2000) throw new Error("任务目标过长（上限 2000 字符）");

  let providerId = input.providerId;
  let modelId = input.modelId;
  if (providerId && modelId) {
    const err = await checkAgentModel(providerId, modelId);
    if (err) throw new Error(err);
  } else {
    const pick = await resolveAgentModel();
    if (!pick) {
      throw new Error(
        "没有可用的工具型模型（Agent 任务必须能调 finish_task）。" +
          "请先配置 Provider Key，或用 LOOM_AGENT_PROVIDER / LOOM_AGENT_MODEL 指定。",
      );
    }
    providerId = pick.providerId;
    modelId = pick.modelId;
  }

  // 预算落库即定死：默认值打底，显式覆盖只接受正数（坏值回退默认，读侧还有一层 parseBudget）。
  const base = DEFAULT_BUDGETS[input.kind];
  const budget: TaskBudget = {
    maxDocs: positiveOr(input.budget?.maxDocs, base.maxDocs),
    maxSteps: positiveOr(input.budget?.maxSteps, base.maxSteps),
    maxTokens: positiveOr(input.budget?.maxTokens, base.maxTokens),
    timeoutMs: positiveOr(input.budget?.timeoutMs, base.timeoutMs),
  };

  const task = await prisma.agentTask.create({
    data: {
      ownerId: input.ownerId,
      kind: input.kind,
      goal,
      scope: JSON.stringify(input.scope ?? {}),
      budget: JSON.stringify(budget),
      trigger: input.trigger ?? "manual",
      providerId,
      modelId,
    },
  });
  logEvent("agent.task.queued", {
    taskId: task.id.slice(0, 8),
    kind: task.kind,
    trigger: task.trigger,
    scopeKeys: Object.keys(input.scope ?? {}).join(","),
  });
  return task;
}

function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

/**
 * 抢占一条 queued 任务并置 running。
 *
 * busyOwners 是调用方（worker）的内存忙集；DB 里的 running 再兜一层——
 * 覆盖"上一个 worker 还活着但内存忙集已丢"（比如被重启过一半）的情况。
 * 返回抢占后的最新行；没有可跑的返回 null。
 */
export async function claimNextTask(busyOwners: ReadonlySet<string>) {
  // 一次取一小批候选：候选里跳过"owner 忙"的，找到第一条真能抢的。
  const candidates = await prisma.agentTask.findMany({
    where: { status: "queued" },
    orderBy: { createdAt: "asc" },
    take: 10,
    select: { id: true, ownerId: true },
  });
  for (const candidate of candidates) {
    if (busyOwners.has(candidate.ownerId)) continue;
    const running = await prisma.agentTask.count({
      where: { ownerId: candidate.ownerId, status: "running" },
    });
    if (running > 0) continue;
    const claimed = await prisma.agentTask.updateMany({
      where: { id: candidate.id, status: "queued" },
      data: { status: "running", startedAt: new Date() },
    });
    if (claimed.count === 1) {
      return prisma.agentTask.findUnique({ where: { id: candidate.id } });
    }
  }
  return null;
}

/**
 * 回收租约过期的 running 行（worker 启动时 + 周期性调用）。
 * 返回收回的条数；每条发一条 queued 事件（reason=lease_expired）——
 * 这是"任务被谁杀掉了"的唯一痕迹。
 */
export async function requeueStaleTasks(now: number = Date.now()): Promise<number> {
  const running = await prisma.agentTask.findMany({
    where: { status: "running" },
    select: { id: true, kind: true, budget: true, startedAt: true },
  });
  let requeued = 0;
  for (const task of running) {
    const budget = parseBudget(task.budget, task.kind as TaskKind);
    if (!isLeaseExpired(task.startedAt, budget, now)) continue;
    const done = await prisma.agentTask.updateMany({
      where: { id: task.id, status: "running" },
      data: { status: "queued", startedAt: null },
    });
    if (done.count === 1) {
      requeued += 1;
      logEvent("agent.task.queued", {
        taskId: task.id.slice(0, 8),
        kind: task.kind,
        reason: "lease_expired",
      });
    }
  }
  return requeued;
}

/** 进度落库（任务台轮询用）：只更新 output.stats，不碰终态。 */
export async function updateTaskProgress(taskId: string, stats: TaskStats): Promise<void> {
  await prisma.agentTask.updateMany({
    where: { id: taskId, status: "running" },
    data: { output: JSON.stringify({ stats }) },
  });
}

/**
 * 收尾：running → done / awaiting_review。
 * 用 updateMany 而不是 update：任务若已被取消（或租约被收回），不覆盖终态。
 */
export async function finishAgentTask(
  taskId: string,
  status: "done" | "awaiting_review",
  output: TaskOutput,
): Promise<void> {
  await prisma.agentTask.updateMany({
    where: { id: taskId, status: "running" },
    data: {
      status,
      output: JSON.stringify(output),
      error: null,
      finishedAt: new Date(),
    },
  });
}

/** 失败终态：reason 截断落库（完整归因靠事件与日志）。 */
export async function failAgentTask(
  taskId: string,
  reason: string,
  output?: TaskOutput,
): Promise<void> {
  await prisma.agentTask.updateMany({
    where: { id: taskId, status: "running" },
    data: {
      status: "failed",
      error: reason.slice(0, 500),
      ...(output ? { output: JSON.stringify(output) } : {}),
      finishedAt: new Date(),
    },
  });
}
