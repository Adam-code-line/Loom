import { logEvent } from "@/lib/observability";

/**
 * Agent worker 的唤醒机制（主题页编译一致性方案 §6.3 第一步，B7）。
 *
 * 三层：
 *   1. **进程内闩锁**：enqueue 后立刻唤醒同进程的 worker（开发态单进程最常见）；
 *   2. **Postgres LISTEN/NOTIFY**：web 进程与 worker 进程分离时，靠 `pg_notify`
 *      跨进程叫醒，不用空转轮询；
 *   3. **指数退避兜底**：没有唤醒就按 5s → 10s → 30s → 60s 退避，有事件立即复位。
 *
 * 设计要点：
 *   - 通知只是"可能有新活"，不携带任务内容——worker 仍以 `claimNextTask` 的
 *     抢占结果为准（多实例天然安全，重复通知只是多查一次）；
 *   - `pg` 连接不可用（没装 / 连不上）只降级为纯轮询，绝不影响任务执行；
 *   - 状态挂在 `globalThis` 上：Next dev 的 HMR 会重复求值模块，闩锁必须跨热更新存活。
 */

/** NOTIFY 频道名（全库唯一即可；payload 为空，只表示"看一眼队列"）。 */
const CHANNEL = "loom_agent_work";

interface WakeState {
  /** 等待唤醒的 resolve（worker 在睡觉时挂在这里）。 */
  waiter: (() => void) | null;
  /** 唤醒发生在 worker 还没睡之前：下一次 waitForWork 立即返回。 */
  pending: boolean;
  /** 跨进程监听器是否已建立（避免重复 connect）。 */
  listening: boolean;
  /** 外部停止标记（worker 关闭时置 true，监听循环不再重连）。 */
  stopped: boolean;
  client: { end: () => Promise<void> } | null;
}

declare global {
  // eslint-disable-next-line no-var
  var __loomAgentWake: WakeState | undefined;
}

function state(): WakeState {
  if (!globalThis.__loomAgentWake) {
    globalThis.__loomAgentWake = {
      waiter: null,
      pending: false,
      listening: false,
      stopped: false,
      client: null,
    };
  }
  return globalThis.__loomAgentWake;
}

/** 唤醒同进程 worker（幂等；没有 waiter 时记 pending，下一次 wait 立即返回）。 */
export function notifyLocalWork(): void {
  const s = state();
  const waiter = s.waiter;
  if (waiter) {
    s.waiter = null;
    waiter();
    return;
  }
  s.pending = true;
}

/**
 * 睡到超时或被唤醒。返回 true 表示"被唤醒"，调用方应把退避重置回最小值。
 * 用一次性的 waiter 而不是 EventEmitter：只需要"叫醒"这一种语义。
 */
export function waitForWork(timeoutMs: number): Promise<boolean> {
  const s = state();
  if (s.pending) {
    s.pending = false;
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (woken: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (s.waiter === wake) s.waiter = null;
      resolve(woken);
    };
    const wake = (): void => finish(true);
    const timer = setTimeout(() => finish(false), Math.max(1, timeoutMs));
    // 不要因为一个休眠的定时器把进程吊住（脚本 / 单测里很关键）。
    timer.unref?.();
    s.waiter = wake;
  });
}

/** 把 Prisma 的 DATABASE_URL 转成 pg 可用的连接串（schema 参数 pg 不认识）。 */
function pgConnectionString(): string | null {
  const raw = process.env.DATABASE_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    url.searchParams.delete("schema");
    url.searchParams.delete("connection_limit");
    url.searchParams.delete("pool_timeout");
    return url.toString();
  } catch {
    return raw;
  }
}

/**
 * 跨进程通知（fire-and-forget）：web 进程建完任务后叫醒独立的 worker。
 * 失败只降级（worker 的退避轮询仍会兜住），不抛错、不阻塞请求。
 */
export function wakeAgentWorker(): void {
  notifyLocalWork();
  void (async () => {
    try {
      const { prisma } = await import("@/lib/db");
      await prisma.$executeRawUnsafe(`SELECT pg_notify('${CHANNEL}', '')`);
    } catch {
      // 纯轮询兜底：不记日志，避免高频噪声。
    }
  })();
}

/**
 * 启动跨进程监听（worker 启动时调用一次）。连接失败会按退避重连；
 * 未配置 DATABASE_URL 或 pg 不可用时静默降级为纯轮询。
 */
export function startWakeupListener(): void {
  const s = state();
  if (s.listening) return;
  s.listening = true;
  s.stopped = false;
  void listenLoop(s, 0);
}

/** 停止监听（worker 关闭时调用）；可再次 start。 */
export async function stopWakeupListener(): Promise<void> {
  const s = state();
  s.stopped = true;
  s.listening = false;
  const client = s.client;
  s.client = null;
  if (client) await client.end().catch(() => undefined);
}

async function listenLoop(s: WakeState, initialDelay: number): Promise<void> {
  const connectionString = pgConnectionString();
  if (!connectionString) {
    s.listening = false;
    return;
  }
  let delay = initialDelay;
  while (!s.stopped) {
    if (delay > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, delay);
        timer.unref?.();
      });
    }
    if (s.stopped) return;
    try {
      const { Client } = await import("pg");
      const client = new Client({ connectionString });
      s.client = client;
      client.on("notification", () => notifyLocalWork());
      client.on("error", (e: Error) => {
        logEvent("agent.worker", { outcome: "notify_error", message: e.message.slice(0, 200) });
      });
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      logEvent("agent.worker", { outcome: "listening" });
      // 连接断了才需要重连；正常的 stop 由 stopped 标记结束。
      await new Promise<void>((resolve) => client.once("end", () => resolve()));
      s.client = null;
      if (s.stopped) return;
      logEvent("agent.worker", { outcome: "notify_closed" });
      // 断开后快速重连（数据库重启等短时故障）。
      delay = 1_000;
    } catch (e) {
      s.client = null;
      logEvent("agent.worker", {
        outcome: "notify_error",
        message: e instanceof Error ? e.message.slice(0, 200) : String(e),
      });
      if (s.stopped) return;
      // 退避重连：1s → 2s → 4s … 30s。期间 worker 仍靠轮询工作。
      delay = Math.min(Math.max(delay, 1_000) * 2, 30_000);
    }
  }
}
