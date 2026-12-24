import { prisma } from "@/lib/db";
import { recordTrace } from "@/lib/dev/trace";
import { logEvent } from "@/lib/observability";
import { contentHash } from "@/lib/wiki/content-hash";

import { createAgentTask } from "./queue";
import { parseTaskScope, type TaskScope } from "./types";

/**
 * 自动编译的 DB 队列（主题页编译一致性方案 §5.4 / §6.3 第二步）。
 *
 * 分工：
 *   - **入队**：L0 判定（membership）在一个防抖窗口内把同标签事件合并成一条
 *     `CompileRequest`；只记"哪些文档变了"，不建任务；
 *   - **派发**：worker 周期性把到期的请求转成一条 `wiki_compile` 任务
 *     （scope.tag 收窄到一个簇），请求置 dispatched 退场；
 *   - **AgentTask 仍是唯一事实源**：这里不存任务状态，失败了也不在这里重试
 *     （租约与重排队已由 queue.ts 负责）。
 *
 * 三道护栏（§5.5）：owner 串行、同标签冷却、每日任务数与 token 预算；
 * 连续失败 2 次后当天不再自动触发该标签，降级为"只提示"。
 *
 * 纯函数（fingerprintOf / buildCompileGoal / sumTaskTokens / scopeTag）与 IO 同文件：
 * 队列语义是一体的；verify 只 import 纯函数，不触发数据库连接。
 */

/** 防抖窗口：同标签事件在 30–120s 内合并成一批（方案 §5.4）。 */
export const COMPILE_DEBOUNCE_MS = 60_000;
/** 同一主题 10 分钟内不重复自动编译。 */
export const COMPILE_COOLDOWN_MS = 10 * 60_000;
/** 每日自动编译任务数上限（按 owner）。 */
export const AUTO_COMPILE_DAILY_MAX = 4;
/** 每日自动编译 token 上限（按 owner，读任务 output.stats.tokens）。 */
export const AUTO_COMPILE_DAILY_TOKENS = 600_000;
/** 同标签连续失败达到该次数 → 当天不再自动触发。 */
export const COMPILE_FAILURE_STOP = 2;
/** 被护栏挡下时的重试间隔（不是丢弃：条件满足后会再派发）。 */
const DEFER_MS = 60 * 60_000;

/**
 * 入队原因（只保留「并入」类）：
 *   - `merge-suggested`：唯一命中的主题页 → 并入；
 *   - `ambiguous`：多个主题并列 → 交给编译判断该并进哪个。
 *
 * `pending-cluster`（新建主题页）不再自动入队：新建会产出新内容、门槛只有
 * 3 篇同标签，全自动容易产噪音，改为用户在「生成主题」处手动触发。
 */
export type CompileRequestReason = "merge-suggested" | "ambiguous";

/** 同批 docIds 的幂等指纹（排序后哈希，顺序不同视为同一批）。 */
export function fingerprintOf(docIds: readonly string[]): string {
  return contentHash([...new Set(docIds)].sort().join(","));
}

/** 派发时写给模型的自然语言目标（模板与任务台手动编译同一套语义）。 */
export function buildCompileGoal(tag: string): string {
  return (
    `自动编译「${tag}」主题簇：把与该标签相关的正式文档整理成主题页。` +
    "素材已标注覆盖关系——已有主题页的并入（sourceDocIds 只增不减），" +
    "没有覆盖的才新建；预算内做不完就如实标部分完成。"
  );
}

/** 从任务 scope JSON 里取标签（自动编译任务用；解析失败返回 null）。 */
export function scopeTag(raw: string | null | undefined): string | null {
  const scope: TaskScope = parseTaskScope(raw);
  return scope.tag ?? null;
}

/** 汇总一批任务的 token（output.stats.tokens；坏 JSON 记 0，不拖垮预算判断）。 */
export function sumTaskTokens(rows: ReadonlyArray<{ output: string }>): number {
  let total = 0;
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.output) as { stats?: { tokens?: unknown } };
      const tokens = parsed.stats?.tokens;
      if (typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0) total += tokens;
    } catch {
      // 坏 output 视为 0：预算是"尽量不超"，不是强一致账本。
    }
  }
  return total;
}

/* ------------------------------ 入队 ------------------------------ */

export interface EnqueueCompileInput {
  ownerId: string;
  /** 归一后的簇标签。 */
  tag: string;
  reason: CompileRequestReason;
  docIds: readonly string[];
}

export type EnqueueOutcome = "queued" | "merged" | "skipped" | "error";

/**
 * 入队 / 合并（同 owner + tag 只有一条 queued，由部分唯一索引兜底）。
 * 幂等：同一批 docIds 重复触发返回 skipped，不刷新 notBefore（防抖窗口不被无限延长）。
 */
export async function enqueueCompileRequest(
  input: EnqueueCompileInput,
  now: number = Date.now(),
): Promise<EnqueueOutcome> {
  const tag = input.tag.trim();
  const docIds = [...new Set(input.docIds.filter(Boolean))];
  if (!tag || docIds.length === 0) return "skipped";
  const fingerprint = fingerprintOf(docIds);

  try {
    const existing = await prisma.compileRequest.findFirst({
      where: { ownerId: input.ownerId, tag, status: "queued" },
      select: { id: true, docIds: true, fingerprint: true },
    });

    if (existing) {
      if (existing.fingerprint === fingerprint) return "skipped";
      let previous: string[] = [];
      try {
        previous = JSON.parse(existing.docIds) as string[];
      } catch {
        previous = [];
      }
      const merged = [...new Set([...previous, ...docIds])];
      await prisma.compileRequest.update({
        where: { id: existing.id },
        data: {
          docIds: JSON.stringify(merged),
          fingerprint: fingerprintOf(merged),
          reason: input.reason,
        },
      });
      logEvent("wiki.compile.request", { outcome: "merged", tag, docs: merged.length });
      return "merged";
    }

    await prisma.compileRequest.create({
      data: {
        ownerId: input.ownerId,
        tag,
        reason: input.reason,
        docIds: JSON.stringify(docIds),
        fingerprint,
        notBefore: new Date(now + COMPILE_DEBOUNCE_MS),
      },
    });
    logEvent("wiki.compile.request", { outcome: "queued", tag, docs: docIds.length });
    return "queued";
  } catch (e) {
    // 并发入队撞部分唯一索引：下一轮事件会合并，这里只留痕不抛。
    logEvent("wiki.compile.request", {
      outcome: "error",
      tag,
      message: e instanceof Error ? e.message.slice(0, 200) : String(e),
    });
    return "error";
  }
}

/* ------------------------------ 派发 ------------------------------ */

export interface CompileDispatchResult {
  dispatched: number;
  deferred: number;
  canceled: number;
}

interface RequestRow {
  id: string;
  ownerId: string;
  tag: string;
  reason: string;
  docIds: string;
  fingerprint: string;
}

/**
 * 把到期的「并入」请求转成 wiki_compile 任务（worker 每个周期调用一次）。
 *
 * 不受 `LOOM_AGENT_AUTO` 总闸约束：自动并入是用户写操作（转正 / 导入 / 改标签）
 * 的延续，不是系统定时主动烧 token；总开关由用户偏好 `autoCompile` 负责——
 * 档位不是 propose 时 `compile-signal` 压根不会入队。定时简报与每周体检仍由
 * `scheduler.ts` 的总闸控制。
 */
export async function dispatchDueCompileRequests(
  now: number = Date.now(),
): Promise<CompileDispatchResult> {
  const result: CompileDispatchResult = { dispatched: 0, deferred: 0, canceled: 0 };

  const due = await prisma.compileRequest.findMany({
    where: { status: "queued", notBefore: { lte: new Date(now) } },
    orderBy: { notBefore: "asc" },
    take: 10,
    select: {
      id: true,
      ownerId: true,
      tag: true,
      reason: true,
      docIds: true,
      fingerprint: true,
    },
  });
  for (const request of due) {
    const before = { ...result };
    await dispatchOne(request, now, result);
    // 开发期 trace（批 6）：编译请求的触发原因与去向，刷新 /dev/trace 即可看。
    recordTrace({
      kind: "compile",
      tag: request.tag,
      reason: request.reason ?? "",
      docs: request.docIds.length,
      outcome:
        result.dispatched > before.dispatched
          ? "dispatched"
          : result.deferred > before.deferred
            ? "deferred"
            : result.canceled > before.canceled
              ? "canceled"
              : "skipped",
    });
  }
  return result;
}

async function dispatchOne(
  request: RequestRow,
  now: number,
  result: CompileDispatchResult,
): Promise<void> {
  try {
    // 历史残留：`pending-cluster` 已改为手动触发（UI「生成主题」），旧请求
    // 直接退场，避免自动派发放开后突然批量新建主题页。
    if (request.reason === "pending-cluster") {
      const canceled = await prisma.compileRequest.updateMany({
        where: { id: request.id, status: "queued" },
        data: { status: "canceled" },
      });
      if (canceled.count > 0) {
        result.canceled += 1;
        logEvent("wiki.compile.request", {
          outcome: "canceled",
          tag: request.tag,
          reason: "manual_new_topic",
        });
      }
      return;
    }

    // 护栏① owner 串行：已有在飞编译（手动或自动）就让路，下个周期再来。
    const active = await prisma.agentTask.count({
      where: {
        ownerId: request.ownerId,
        kind: "wiki_compile",
        status: { in: ["queued", "running"] },
      },
    });
    if (active > 0) {
      await defer(request.id, now + DEFER_MS, "owner_busy");
      result.deferred += 1;
      return;
    }

    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const todayAuto = await prisma.agentTask.findMany({
      where: {
        ownerId: request.ownerId,
        kind: "wiki_compile",
        trigger: "signal",
        createdAt: { gte: dayStart },
      },
      select: { status: true, scope: true, output: true },
    });

    // 护栏② 每日预算（任务数 + token）：超了顺延一小时，不是丢弃。
    const tokens = sumTaskTokens(todayAuto);
    if (todayAuto.length >= AUTO_COMPILE_DAILY_MAX || tokens >= AUTO_COMPILE_DAILY_TOKENS) {
      await defer(request.id, now + DEFER_MS, "daily_budget");
      result.deferred += 1;
      return;
    }

    // 护栏③ 同标签连续失败降级：当天不再自动触发，转由「待并入」提示兜底。
    const failures = todayAuto.filter(
      (task) => task.status === "failed" && scopeTag(task.scope) === request.tag,
    ).length;
    if (failures >= COMPILE_FAILURE_STOP) {
      const canceled = await prisma.compileRequest.updateMany({
        where: { id: request.id, status: "queued" },
        data: { status: "canceled" },
      });
      if (canceled.count > 0) {
        result.canceled += 1;
        logEvent("wiki.compile.request", {
          outcome: "canceled",
          tag: request.tag,
          reason: "repeat_failure",
        });
      }
      return;
    }

    // 护栏④ 冷却：同一标签 10 分钟内跑过（含手动），顺延到冷却结束。
    const recent = await prisma.agentTask.findMany({
      where: {
        ownerId: request.ownerId,
        kind: "wiki_compile",
        createdAt: { gte: new Date(now - COMPILE_COOLDOWN_MS) },
      },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { scope: true, createdAt: true },
    });
    const sameTag = recent.find((task) => scopeTag(task.scope) === request.tag);
    if (sameTag) {
      const until = sameTag.createdAt.getTime() + COMPILE_COOLDOWN_MS;
      await defer(request.id, Math.max(until, now + 1_000), "cooldown");
      result.deferred += 1;
      return;
    }

    const task = await createAgentTask({
      ownerId: request.ownerId,
      kind: "wiki_compile",
      goal: buildCompileGoal(request.tag),
      // 一次任务只编译一个簇（与预算语义一致）。
      scope: { tag: request.tag },
      trigger: "signal",
      source: "wiki",
    });
    if (task.deduped) {
      await defer(request.id, now + DEFER_MS, "active_task");
      result.deferred += 1;
      return;
    }

    const claimed = await prisma.compileRequest.updateMany({
      where: { id: request.id, status: "queued" },
      data: { status: "dispatched" },
    });
    if (claimed.count > 0) {
      result.dispatched += 1;
      logEvent("wiki.compile.request", {
        outcome: "dispatched",
        tag: request.tag,
        taskId: task.id.slice(0, 8),
      });
    }
  } catch (e) {
    // 典型原因：没配可用的工具型模型。退避而非丢弃，配好模型后还能自动补上。
    await defer(request.id, now + DEFER_MS, "dispatch_error").catch(() => null);
    result.deferred += 1;
    logEvent("wiki.compile.request", {
      outcome: "error",
      tag: request.tag,
      message: e instanceof Error ? e.message.slice(0, 200) : String(e),
    });
  }
}

async function defer(id: string, until: number, reason: string): Promise<void> {
  await prisma.compileRequest.updateMany({
    where: { id, status: "queued" },
    data: { notBefore: new Date(until) },
  });
  logEvent("wiki.compile.request", { outcome: "deferred", reason });
}
