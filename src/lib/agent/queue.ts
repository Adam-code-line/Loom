import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

import { checkAgentModel, resolveAgentModel } from "./model";
import { unsupportedScopeFields } from "./scope";
import { claimNextQueuedTask, transitionTask } from "./task-machine";
import { wakeAgentWorker } from "./wakeup";
import { COMPILE_INFLIGHT_TASK_STATUSES, DEDUPE_TASK_STATUSES } from "./task-status";

export { appendTaskEvent } from "./task-timeline";
import {
  DEFAULT_BUDGETS,
  DEDUPE_KINDS,
  KIND_LABELS,
  MAX_ATTEMPTS,
  decideLeaseReclaim,
  isLeaseExpired,
  isRetriableFailure,
  isTaskKind,
  parseBudget,
  parseTaskScope,
  type TaskBudget,
  type TaskKind,
  type TaskOutput,
  type TaskScope,
  type TaskStats,
  type TaskSource,
  type TaskTrigger,
} from "./types";

/**
 * Agent 任务队列（docs/05-对话与Agent/Agent编排方案.md §5.2，A0）。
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
  /** 来源入口（B4）：对话 / 今天页 / 任务台 / 文档页 / 定时。 */
  source?: TaskSource;
  /** 显式指定模型；不传则走 resolveAgentModel() 的默认优先级。 */
  providerId?: string;
  modelId?: string;
  /** 调度优先级（越大越先跑；默认 0）。B4：简报可优先于编译。 */
  priority?: number;
}

/**
 * 在飞去重口径（`DEDUPE_KINDS` 由 definitions.ts 唯一定义）：
 *   - daily_brief / lint_audit 按 owner+kind 去重（同一 owner + kind 同时最多一条在飞）；
 *   - wiki_compile 按 **owner + tag** 去重（见 findActiveWikiCompile）——同一标签簇
 *     同时只允许一条在途编译，防止用户连点「并入/生成主题」烧两次预算、产出互相竞争的提案；
 *   - 自定义任务不去重。
 * 与数据库里的部分唯一索引（migration 20261206140000_agent_task_dedupe）同一口径。
 */

/** wiki_compile 在途状态：已下发但还没签收/落定（提案待签收也算在途）。 */
export const WIKI_COMPILE_INFLIGHT_STATUSES = COMPILE_INFLIGHT_TASK_STATUSES;

function wikiCompileScopeTag(scopeJson: string): string | null {
  try {
    return parseTaskScope(scopeJson).tag ?? null;
  } catch {
    return null;
  }
}

/**
 * 同 owner + tag 的在途 wiki_compile（tag 级去重用）。
 *
 * scope 是 JSON 字符串列：判定下沉到 SQL（`scope::jsonb ->> 'tag'`），不再
 * `take 50` 后回内存过滤（违反 §7.2-17：固定 take 不是业务全集，在途多时会漏判）。
 * 比较前 btrim：解析口径（parseTaskScope）会 trim 标签。
 */
async function findActiveWikiCompile(ownerId: string, tag: string) {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "AgentTask"
    WHERE "ownerId" = ${ownerId}
      AND "kind" = 'wiki_compile'
      AND "status" IN (${Prisma.join([...WIKI_COMPILE_INFLIGHT_STATUSES])})
      AND btrim("scope"::jsonb ->> 'tag') = ${tag.trim()}
    ORDER BY "createdAt" DESC
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  return prisma.agentTask.findUnique({ where: { id: rows[0].id } });
}

/**
 * 素材指纹级去重（`主题页重复编译防护与合并方案` §4.2，P2）：
 * 同 owner 下在途 `wiki_compile` 若 scope.fingerprint 相同 → 复用已有任务。
 *
 * 兜住 tag 级去重漏判的「不同标签、同一批文档」。只比存好的指纹、不重算文档集；
 * 不设固定 take：在途编译受 tag / 指纹两重约束，数量有界（§7.2-17）。
 */
async function findActiveWikiCompileByFingerprint(ownerId: string, fingerprint: string) {
  const rows = await prisma.agentTask.findMany({
    where: {
      ownerId,
      kind: "wiki_compile",
      status: { in: [...WIKI_COMPILE_INFLIGHT_STATUSES] },
    },
    select: { id: true, scope: true },
  });
  const hit = rows.find((row) => parseTaskScope(row.scope).fingerprint === fingerprint);
  if (!hit) return null;
  return prisma.agentTask.findUnique({ where: { id: hit.id } });
}

/** 当前 owner 所有在途 wiki_compile 的 tag 集合（UI 显示「处理中…」用）。 */export async function getInFlightWikiCompileTags(ownerId: string): Promise<Set<string>> {
  // 不设固定 take：在飞编译受 tag 级去重约束，数量有界；固定 take 会让 UI 漏标。
  const tasks = await prisma.agentTask.findMany({
    where: {
      ownerId,
      kind: "wiki_compile",
      status: { in: [...WIKI_COMPILE_INFLIGHT_STATUSES] },
    },
    select: { scope: true },
  });
  const tags = new Set<string>();
  for (const t of tasks) {
    const tag = wikiCompileScopeTag(t.scope);
    if (tag) tags.add(tag);
  }
  return tags;
}

export function isDedupedKind(kind: TaskKind): boolean {
  return DEDUPE_KINDS.includes(kind);
}

export type CreatedAgentTask = Awaited<ReturnType<typeof prisma.agentTask.create>> & {
  /** true = 命中在飞任务，没有新建（API 用它给前端提示，不打断用户操作）。 */
  deduped: boolean;
};

/** 找一条同 owner + kind 的已占位任务（在跑 / 待签收，口径见 DEDUPE_TASK_STATUSES）。 */
async function findActiveTask(ownerId: string, kind: TaskKind) {
  return prisma.agentTask.findFirst({
    where: { ownerId, kind, status: { in: [...DEDUPE_TASK_STATUSES] } },
    orderBy: { createdAt: "desc" },
  });
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";
}

/**
 * 建任务。模型可用性在此校验（服务端唯一可信的入口）。
 *
 * 幂等（B5）：daily_brief / lint_audit 在飞时不重复建，直接返回已有任务并标
 * `deduped`。并发下靠部分唯一索引兜底——第二个 create 命中 P2002 时回查已有行。
 */
export async function createAgentTask(input: CreateAgentTaskInput): Promise<CreatedAgentTask> {
  if (!isTaskKind(input.kind)) {
    throw new Error(`未知任务类型：${input.kind}`);
  }
  const goal = input.goal.trim();
  if (!goal) throw new Error("任务目标不能为空");
  if (goal.length > 2000) throw new Error("任务目标过长（上限 2000 字符）");

  // 作用域适用性校验（批 1）：不支持的字段显式传了就拒绝（API 映射 422），
  // 不再静默忽略——那会让提示词声明的作用域与预计算实际范围不一致。
  const unsupported = unsupportedScopeFields(input.kind, input.scope ?? {});
  if (unsupported.length > 0) {
    throw new Error(
      `任务类型「${KIND_LABELS[input.kind]}」不支持作用域字段：${unsupported.join("、")}` +
        "（该任务按全量范围运行，请去掉这些参数后重试）",
    );
  }

  // 素材指纹只服务 wiki_compile 的在途去重：别的 kind 传了就拒绝（不静默忽略）。
  if (input.scope?.fingerprint && input.kind !== "wiki_compile") {
    throw new Error("作用域字段 fingerprint 只用于 wiki_compile 的在途去重");
  }

  if (isDedupedKind(input.kind)) {
    const existing = await findActiveTask(input.ownerId, input.kind);
    if (existing) {
      logEvent("agent.task.deduped", {
        taskId: existing.id.slice(0, 8),
        kind: existing.kind,
        status: existing.status,
      });
      return { ...existing, deduped: true };
    }
  }

  // wiki_compile 按 tag 去重：同一标签簇已有在途任务（含待签收）时不再新建，  // 直接复用已有任务并标 deduped——避免连点「并入/生成主题」产生重复提案。
  if (input.kind === "wiki_compile" && input.scope?.tag) {
    const existing = await findActiveWikiCompile(input.ownerId, input.scope.tag);
    if (existing) {
      logEvent("agent.task.deduped", {
        taskId: existing.id.slice(0, 8),
        kind: existing.kind,
        status: existing.status,
        wikiTag: input.scope.tag,
      });
      return { ...existing, deduped: true };
    }
  }

  // 素材指纹去重（P2）：不同标签、同一批文档 → 复用同一批在途编译，不并发烧两份额度。
  if (input.kind === "wiki_compile" && input.scope?.fingerprint) {
    const existing = await findActiveWikiCompileByFingerprint(
      input.ownerId,
      input.scope.fingerprint,
    );
    if (existing) {
      logEvent("agent.task.deduped", {
        taskId: existing.id.slice(0, 8),
        kind: existing.kind,
        status: existing.status,
        wikiFingerprint: input.scope.fingerprint.slice(0, 8),
      });
      return { ...existing, deduped: true };
    }
  }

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
    scanLimit: positiveOr(input.budget?.scanLimit, base.scanLimit),
    maxSteps: positiveOr(input.budget?.maxSteps, base.maxSteps),
    maxTokens: positiveOr(input.budget?.maxTokens, base.maxTokens),
    maxContextTokens: positiveOr(input.budget?.maxContextTokens, base.maxContextTokens),
    maxCompletionTokens: positiveOr(
      input.budget?.maxCompletionTokens,
      base.maxCompletionTokens,
    ),
    timeoutMs: positiveOr(input.budget?.timeoutMs, base.timeoutMs),
  };

  let task: Awaited<ReturnType<typeof prisma.agentTask.create>>;
  try {
    task = await prisma.agentTask.create({
      data: {
        ownerId: input.ownerId,
        kind: input.kind,
        goal,
        scope: JSON.stringify(input.scope ?? {}),
        budget: JSON.stringify(budget),
        trigger: input.trigger ?? "manual",
        source: input.source ?? "unknown",
        providerId,
        modelId,
        priority:
          typeof input.priority === "number" && Number.isFinite(input.priority)
            ? Math.floor(input.priority)
            : 0,
      },
    });
  } catch (e) {
    // 并发兜底：部分唯一索引挡住第二条在飞任务时，回查已有行按去重返回。
    if (isDedupedKind(input.kind) && isUniqueViolation(e)) {
      const existing = await findActiveTask(input.ownerId, input.kind);
      if (existing) {
        logEvent("agent.task.deduped", {
          taskId: existing.id.slice(0, 8),
          kind: existing.kind,
          status: existing.status,
          reason: "unique_conflict",
        });
        return { ...existing, deduped: true };
      }
    }
    throw e;
  }
  logEvent("agent.task.queued", {
    taskId: task.id.slice(0, 8),
    kind: task.kind,
    trigger: task.trigger,
    source: task.source,
    scopeKeys: Object.keys(input.scope ?? {}).join(","),
  });
  // 唤醒（B7）：同进程闩锁 + 跨进程 pg_notify。worker 没在跑时通知自然丢弃。
  wakeAgentWorker();
  return { ...task, deduped: false };
}

function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

/**
 * 抢占一条 queued 任务并置 running（批 3：统一 SQL 抢占，唯一实现在 task-machine）。
 *
 * busyOwners 是调用方（worker）的内存忙集；DB 里的 running 再兜一层——
 * 覆盖"上一个 worker 还活着但内存忙集已丢"（比如被重启过一半）的情况。
 *
 * 排序：priority 大的先跑，同优先级按入队时间（B4）。
 * 抢占时 attempts +1 并写入 leaseOwner（多实例诊断，B4）。
 * 返回抢占后的最新行；没有可跑的返回 null。
 */
export async function claimNextTask(
  busyOwners: ReadonlySet<string>,
  workerId?: string,
) {
  return claimNextQueuedTask(busyOwners, workerId);
}

/**
 * 回收租约过期的 running 行（worker 启动时 + 周期性调用）。
 *
 * 判定统一走 `decideLeaseReclaim`（主流程审查 M5）：未过期不动；过期且
 * `attempts < MAX_ATTEMPTS` 重排（queued 事件 reason=lease_expired）；
 * 超过上限置 failed（`error="lease_expired"` + failed 事件）——
 * 否则必然超时的任务会被回收循环无限重排，每轮烧一次模型调用。
 * 返回重排的条数。
 */
export async function requeueStaleTasks(now: number = Date.now()): Promise<number> {
  const running = await prisma.agentTask.findMany({
    where: { status: "running" },
    select: { id: true, kind: true, budget: true, startedAt: true, attempts: true },
  });
  let requeued = 0;
  for (const task of running) {
    const budget = parseBudget(task.budget, task.kind as TaskKind);
    const action = decideLeaseReclaim({
      leaseExpired: isLeaseExpired(task.startedAt, budget, now),
      attempts: task.attempts,
    });
    if (action === "skip") continue;

    if (action === "fail") {
      const failed = await transitionTask({
        taskId: task.id,
        from: ["running"],
        to: "failed",
        data: { error: "lease_expired" },
        now: new Date(now),
        taskEvent: "失败：租约过期",
      });
      if (failed) {
        logEvent("agent.task.failed", {
          taskId: task.id.slice(0, 8),
          kind: task.kind,
          reason: "lease_expired",
          attempts: task.attempts,
        });
      }
      continue;
    }

    const requeuedNow = await transitionTask({
      taskId: task.id,
      from: ["running"],
      to: "queued",
      data: { startedAt: null, leaseOwner: null },
      now: new Date(now),
    });
    if (requeuedNow) {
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
  // 按子键合并写（批 3）：只更新 stats，不覆盖 output 里的其它子键（summary /
  // deliverableDocId / partialReason 等已落库的内容）。
  const row = await prisma.agentTask.findUnique({
    where: { id: taskId },
    select: { output: true, status: true },
  });
  if (!row || row.status !== "running") return;
  let prev: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.output);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      prev = parsed as Record<string, unknown>;
    }
  } catch {
    // 脏 JSON：当作空对象，progress 仍可写（终态 output 会整体覆盖）。
  }
  await prisma.agentTask.updateMany({
    where: { id: taskId, status: "running" },
    data: { output: JSON.stringify({ ...prev, stats }) },
  });
}

/**
 * 收尾：running → done / awaiting_review。
 * 条件更新见 task-machine（状态机唯一入口）；任务若已被取消（或租约被收回），
 * 不覆盖终态。
 */
export async function finishAgentTask(
  taskId: string,
  status: "done" | "awaiting_review",
  output: TaskOutput,
): Promise<void> {
  await transitionTask({
    taskId,
    from: ["running"],
    to: status,
    data: {
      output: JSON.stringify(output),
      error: null,
      // awaiting_review 不是终态，状态机不会写 finishedAt；但待签收的复核保留期
      // 以 finishedAt 为起点（缺失视为超期脏行，会连提案一起置 stale），
      // 所以「产出完成时刻」必须在这里落库（守卫 reconcile-tasks.test.ts）。
      finishedAt: new Date(),
    },
    taskEvent:
      output.summary?.trim() || (status === "awaiting_review" ? "完成，等待签收" : "完成"),
  });
}

/**
 * 失败收场：reason 截断落库（完整归因靠事件与日志）。
 *
 * B4：瞬时故障（超时 / provider 抖动）在首次尝试时自动重排队一次——
 * attempts 已在抢占时 +1，达到 MAX_ATTEMPTS 后不再重试，避免坏配置无限烧钱。
 * 任务内容类失败（预算耗尽 / 缺工具 / 空转）不重试。
 */
export async function failAgentTask(
  taskId: string,
  reason: string,
  output?: TaskOutput,
): Promise<void> {
  const row = await prisma.agentTask.findUnique({
    where: { id: taskId },
    select: { attempts: true, kind: true, status: true },
  });
  if (
    row &&
    row.status === "running" &&
    row.attempts < MAX_ATTEMPTS &&
    isRetriableFailure(reason)
  ) {
    const requeued = await transitionTask({
      taskId,
      from: ["running"],
      to: "queued",
      data: {
        startedAt: null,
        leaseOwner: null,
        error: reason.slice(0, 500),
      },
    });
    if (requeued) {
      logEvent("agent.task.queued", {
        taskId: taskId.slice(0, 8),
        kind: row.kind,
        reason: "retry",
        attempt: row.attempts,
      });
      return;
    }
  }
  await transitionTask({
    taskId,
    from: ["running"],
    to: "failed",
    data: {
      error: reason.slice(0, 500),
      ...(output ? { output: JSON.stringify(output) } : {}),
    },
    taskEvent: `失败：${reason}`,
  });
}
