import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

import { createAgentTask } from "./queue";
import { DEFAULT_GOALS } from "./types";

/**
 * 定时调度（docs/Agent编排方案.md §8，A3）。
 *
 * 三级触发里的"定时"一级：每日简报（每天 HH:mm）、每周一体检（周一 HH:mm）。
 * 自实现 60s tick，不引 croner（方案 §8 的"需要完整 cron 再引"口径）。
 *
 * 四条硬规矩：
 *   1. **默认关**（拍板③）：`LOOM_AGENT_AUTO=1` 才启用；自托管默认谨慎。
 *   2. **按 (kind, 当日 / 当周) 去重**：靠 AgentTask 里 `trigger=schedule` 的
 *      最近一条创建时间判断——重启 / 多 tick 不会重复建任务；
 *   3. **只建任务，不自动签收**：定时任务的产出照样进任务台等签收；
 *   4. **owner 扇出有界**：只给近 14 天有活动（改过文档 / 跑过任务）的 owner
 *      建任务，封顶 50——方案没写扇出口径，自托管语境下避免给僵尸账号烧 token。
 *
 * 纯函数（dueSchedules / startOfDay / startOfWeek / parseHhMm）与 DB 部分同文件：
 * 调度语义是一体的；verify 只 import 纯函数，不触发数据库连接。
 */

export interface SchedulerConfig {
  /** LOOM_AGENT_AUTO=1 才为真（默认关）。 */
  enabled: boolean;
  /** 每日简报时刻：本地时区零点起的分钟数。 */
  briefAt: number;
  /** 每周一体检时刻：同上。 */
  lintAt: number;
}

export const DEFAULT_BRIEF_AT = "08:00";
export const DEFAULT_LINT_AT = "09:00";

/** 解析 "HH:mm" 为分钟数；坏值回退 fallback（fallback 也坏就是 0）。 */
export function parseHhMm(raw: string | undefined, fallback: string): number {
  const parse = (text: string): number | null => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    return h <= 23 && min <= 59 ? h * 60 + min : null;
  };
  return parse(raw ?? "") ?? parse(fallback) ?? 0;
}

/** 从环境变量读调度配置（每次 tick 现读，改环境变量重启即生效）。 */
export function schedulerConfig(
  env: Record<string, string | undefined> = process.env,
): SchedulerConfig {
  return {
    enabled: env.LOOM_AGENT_AUTO === "1",
    briefAt: parseHhMm(env.LOOM_BRIEF_AT, DEFAULT_BRIEF_AT),
    lintAt: parseHhMm(env.LOOM_LINT_AT, DEFAULT_LINT_AT),
  };
}

/** 本地时区的当日零点。 */
export function startOfDay(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** 本地时区的本周一零点（周日 getDay()=0 归到上一个周一）。 */
export function startOfWeek(now: Date): Date {
  const day = now.getDay();
  const offset = day === 0 ? 6 : day - 1;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
  return monday;
}

export type ScheduledKind = "daily_brief" | "lint_audit";

export interface DueFire {
  kind: ScheduledKind;
}

/**
 * 纯函数：此刻该触发哪些定时任务。
 *
 * lastRun = 该 kind 最近一条 `trigger=schedule` 任务的创建时间（没有则 null）。
 * 判据：开关开 && 已过当日时刻 && 今天（简报）/ 本周（体检）还没建过。
 * 服务在时刻之后才启动也会补——"今天还没简报"就建，宽限到当天结束。
 */
export function dueSchedules(
  now: Date,
  config: SchedulerConfig,
  lastRun: { daily_brief: Date | null; lint_audit: Date | null },
): DueFire[] {
  if (!config.enabled) return [];
  const minutes = now.getHours() * 60 + now.getMinutes();
  const fires: DueFire[] = [];
  if (minutes >= config.briefAt) {
    const dayStart = startOfDay(now);
    if (!lastRun.daily_brief || lastRun.daily_brief < dayStart) {
      fires.push({ kind: "daily_brief" });
    }
  }
  if (now.getDay() === 1 && minutes >= config.lintAt) {
    const weekStart = startOfWeek(now);
    if (!lastRun.lint_audit || lastRun.lint_audit < weekStart) {
      fires.push({ kind: "lint_audit" });
    }
  }
  return fires;
}

/* ------------------------------ DB 部分 ------------------------------ */

/** owner 活跃窗口：近 14 天有文档变更或跑过任务。 */
const ACTIVE_WINDOW_DAYS = 14;
const MAX_OWNERS = 50;

/** 建任务失败的退避（没配模型时别每 60s 刷一次日志）。 */
const FAILURE_BACKOFF_MS = 10 * 60_000;
let lastFailureAt = 0;

export interface ScheduleFireResult {
  ownerId: string;
  kind: ScheduledKind;
}

/**
 * 跑一轮调度：对每个活跃 owner 算出到期的 kind 并建任务。
 *
 * ownerIds 参数是给冒烟 / 测试注入的（只对指定 owner 扇出）；
 * 生产调用不传，走 activeOwners()。
 * 返回本轮真正建出来的任务（给冒烟断言与日志用）。
 */
export async function runScheduledTick(
  now: Date = new Date(),
  ownerIds?: string[],
): Promise<ScheduleFireResult[]> {
  const config = schedulerConfig();
  if (!config.enabled) return [];
  if (Date.now() - lastFailureAt < FAILURE_BACKOFF_MS) return [];

  const owners = ownerIds ?? (await activeOwners(now));
  const fired: ScheduleFireResult[] = [];
  for (const ownerId of owners) {
    const [dailyLast, lintLast] = await Promise.all([
      lastScheduledRun(ownerId, "daily_brief"),
      lastScheduledRun(ownerId, "lint_audit"),
    ]);
    const due = dueSchedules(now, config, {
      daily_brief: dailyLast,
      lint_audit: lintLast,
    });
    for (const fire of due) {
      const goal = DEFAULT_GOALS[fire.kind];
      if (!goal) continue;
      try {
        await createAgentTask({
          ownerId,
          kind: fire.kind,
          goal,
          trigger: "schedule",
          source: "schedule",
        });
        fired.push({ ownerId, kind: fire.kind });
        logEvent("agent.schedule.fired", { kind: fire.kind });
      } catch (e) {
        // 典型原因：没配可用的工具型模型。退避一段时间，不打断别的 owner。
        lastFailureAt = Date.now();
        // eslint-disable-next-line no-console
        console.warn(
          "[loom][agent] 定时任务创建失败（" +
            fire.kind +
            "）：" +
            (e instanceof Error ? e.message : String(e)),
        );
      }
    }
  }
  return fired;
}

async function lastScheduledRun(ownerId: string, kind: ScheduledKind): Promise<Date | null> {
  const row = await prisma.agentTask.findFirst({
    where: { ownerId, kind, trigger: "schedule" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return row?.createdAt ?? null;
}

async function activeOwners(now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - ACTIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const users = await prisma.user.findMany({
    where: {
      OR: [
        { documents: { some: { updatedAt: { gte: since } } } },
        { agentTasks: { some: { createdAt: { gte: since } } } },
      ],
    },
    select: { id: true },
    take: MAX_OWNERS,
  });
  return users.map((user) => user.id);
}

/** 调度循环的全局态（HMR / instrumentation 重复调用不会起第二个 tick）。 */
interface SchedulerState {
  stopped: boolean;
}

declare global {
  // eslint-disable-next-line no-var
  var __loomAgentScheduler: SchedulerState | undefined;
}

const TICK_MS = 60_000;

/**
 * 启动调度循环（幂等）。挂两层生命周期：
 *   - 生产：独立 worker 进程（scripts/agent-worker.ts 里 startAgentWorker 之后）；
 *   - 开发：instrumentation 内嵌 worker 同一次启动。
 * 开关关着时什么都不做（连 interval 都不建）。
 */
export function startScheduler(intervalMs: number = TICK_MS): void {
  if (!schedulerConfig().enabled) return;
  if (globalThis.__loomAgentScheduler) return;
  const state: SchedulerState = { stopped: false };
  globalThis.__loomAgentScheduler = state;

  const tick = async (): Promise<void> => {
    if (state.stopped) return;
    try {
      const fired = await runScheduledTick();
      if (fired.length > 0) {
        // eslint-disable-next-line no-console
        console.info(
          `[loom][agent] 定时任务已建：${fired.map((f) => f.kind).join(",")}`,
        );
      }
    } catch (e) {
      // 库抖动等基础设施问题：下个 tick 再试（与 worker 轮询同款策略）。
      // eslint-disable-next-line no-console
      console.warn(
        "[loom][agent] 调度 tick 失败：" + (e instanceof Error ? e.message : String(e)),
      );
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
}

export function stopScheduler(): void {
  const state = globalThis.__loomAgentScheduler;
  if (state) state.stopped = true;
}
