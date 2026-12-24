import { ensureExtensions } from "@/lib/extensions/loader";
import { logEvent } from "@/lib/observability";

import { cleanupAgentProposals, reconcileStuckTasks } from "./cleanup";
import { dispatchDueCompileRequests } from "./compile-queue";
import { claimNextTask, requeueStaleTasks } from "./queue";
import { runAgentTask } from "./runner";
import { autoMergeAllOwners } from "@/lib/wiki/auto-merge";
import { runSubscriptionTick } from "@/lib/inbox/subscriptions";
import { startScheduler, stopScheduler } from "./scheduler";
import { startWakeupListener, stopWakeupListener, waitForWork } from "./wakeup";

/**
 * Agent worker（docs/05-对话与Agent/Agent编排方案.md §5.2，A0）。
 *
 * 两种跑法共用这一个循环：
 *   - 生产：`pnpm agent:worker` 独立进程（scripts/agent-worker.ts）；
 *   - 开发：instrumentation 内嵌（LOOM_AGENT_INLINE=1，`pnpm dev` 零额外终端）。
 *
 * 循环语义：抢一条 → 跑完 → 立刻抢下一条；抢不到就等唤醒 / 指数退避
 * （5s → 10s → 30s → 60s，`enqueue` 的进程内唤醒或跨进程 LISTEN/NOTIFY 会立即复位）。
 * 任务串行跑（单循环天然串行 + claimNextTask 的同 owner 互斥），
 * 避免两个任务同时给同一篇文档出提案。
 *
 * 健壮性：任何异常都不退出循环（worker 因一次库抖动挂掉，任务就永远没人跑）；
 * 任务本身崩溃由 runAgentTask 自收场，进程被杀由租约回收（requeueStaleTasks）。
 */

const POLL_MS = 5_000;
/** 空队列退避上限：没有新任务时最长 60s 查一次（有唤醒立即复位）。 */
const POLL_MAX_MS = 60_000;
const LEASE_SWEEP_MS = 60_000;
/** 提案清理是低频旁路（6 小时一次），不跟着 60s 巡检刷库。 */
const CLEANUP_SWEEP_MS = 6 * 60 * 60_000;
/**
 * 自动编译请求的派发周期（B6）：防抖窗口 60s，15s 检查一次足够，
 * 不必跟着 5s 的抢占节奏空转。
 */
const COMPILE_DISPATCH_MS = 15_000;
/**
 * 确定性并入的每日兜底：覆盖「先有文档、后建主题页」以及编译失败后不再有
 * 写事件的存量。只做元数据追加，不调模型，所以可以低频全量跑。
 */
const AUTO_MERGE_SWEEP_MS = 24 * 60 * 60_000;
/**
 * 订阅源同步（批 6 A6）：低频旁路，10 分钟看一次；每个订阅内部还有
 * 15 分钟最小间隔（`SUBSCRIPTION_MIN_INTERVAL_MS`），这里只负责"该轮到谁"。
 */
const SUBSCRIPTION_SWEEP_MS = 10 * 60_000;

/**
 * 本进程的 worker 标识（B4）：写入 AgentTask.leaseOwner，多实例时能看出
 * 某条任务被哪个进程抢走/卡住。单机只是诊断信息，不参与正确性。
 */
const WORKER_ID = `w-${process.pid}-${Math.random().toString(36).slice(2, 6)}`;

/**
 * 同进程并发数（批 3）：默认 1 = 完全串行，行为与之前一致。
 * 调大后每个协程各抢各的（SQL SKIP LOCKED），共享同一份忙集保证
 * "同一 owner 同时只跑一条"——两个任务同时给同一篇文档出提案的前提不成立。
 * 上限 4：单机自托管不需要更多，再大只会把 provider 限流打到报错。
 */
function resolveConcurrency(): number {
  const raw = Number(process.env.LOOM_AGENT_CONCURRENCY ?? 1);
  if (!Number.isFinite(raw)) return 1;
  return Math.min(Math.max(Math.floor(raw), 1), 4);
}

interface WorkerState {
  stopped: boolean;
  /** 同 owner 忙集：多个协程共享（批 3）。 */
  busyOwners: Set<string>;
}

declare global {
  // eslint-disable-next-line no-var
  var __loomAgentWorker: WorkerState | undefined;
}

/** 启动 worker（幂等：HMR / instrumentation 重复调用不会起第二个循环）。 */
export function startAgentWorker(): void {
  if (globalThis.__loomAgentWorker) return;
  const state: WorkerState = { stopped: false, busyOwners: new Set() };
  globalThis.__loomAgentWorker = state;
  ensureExtensions();
  // 定时调度与 worker 同生命周期（方案 §8，A3）：开关关着时它是空操作。
  startScheduler();
  // 跨进程唤醒（B7）：web 进程 enqueue 后 pg_notify，这里 LISTEN 后立即抢任务。
  // 连不上数据库只降级为轮询，不影响 worker 本身。
  startWakeupListener();
  const concurrency = resolveConcurrency();
  for (let slot = 0; slot < concurrency; slot += 1) {
    void loop(state, slot);
  }
}

/** 请求停止（当前任务跑完后退出；脚本的 SIGINT 处理用）。 */
export function stopAgentWorker(): void {
  const state = globalThis.__loomAgentWorker;
  if (state) state.stopped = true;
  stopScheduler();
  void stopWakeupListener();
}

async function loop(state: WorkerState, slot: number): Promise<void> {
  let lastSweep = 0;
  let lastCleanup = 0;
  let lastDispatch = 0;
  let lastAutoMerge = 0;
  let lastSubscription = 0;
  /** 空队列退避（B7）：被唤醒即复位，避免 5s 空转又不牺牲延迟。 */
  let backoff = POLL_MS;
  while (!state.stopped) {
    try {
      const now = Date.now();
      if (now - lastSweep >= LEASE_SWEEP_MS) {
        lastSweep = now;
        await requeueStaleTasks(now);
      }
      // 自动编译（B6）：到期的 CompileRequest → wiki_compile 任务。护栏在
      // dispatchDueCompileRequests 内部；失败只留痕，不影响抢占。
      if (now - lastDispatch >= COMPILE_DISPATCH_MS) {
        lastDispatch = now;
        try {
          await dispatchDueCompileRequests(now);
        } catch (e) {
          // 队列侧抖动（或模型未配置）：下一个周期再试（旁路失败必须留痕）。
          logEvent("agent.worker", {
            outcome: "sweep_error",
            job: "compile_dispatch",
            message: errorMessage(e),
          });
        }
      }
      // 确定性并入兜底（每日）：只补来源声明，不花 token；失败下一轮再来。
      if (now - lastAutoMerge >= AUTO_MERGE_SWEEP_MS) {
        lastAutoMerge = now;
        try {
          await autoMergeAllOwners();
        } catch (e) {
          // 并入是旁路：失败不影响任务抢占。
          logEvent("agent.worker", {
            outcome: "sweep_error",
            job: "auto_merge",
            message: errorMessage(e),
          });
        }
      }
      // 订阅源同步（A6）：只写 Inbox 草稿，低频旁路；失败只留痕。
      if (now - lastSubscription >= SUBSCRIPTION_SWEEP_MS) {
        lastSubscription = now;
        try {
          await runSubscriptionTick(now);
        } catch (e) {
          logEvent("agent.worker", {
            outcome: "sweep_error",
            job: "subscription_sync",
            message: errorMessage(e),
          });
        }
      }
      if (now - lastCleanup >= CLEANUP_SWEEP_MS) {
        lastCleanup = now;
        try {
          await cleanupAgentProposals(now);
        } catch (e) {
          // 清理是旁路：失败不阻塞抢占（下个周期再试）。
          logEvent("agent.worker", {
            outcome: "sweep_error",
            job: "proposal_cleanup",
            message: errorMessage(e),
          });
        }
        try {
          // 卡在待签收、但提案已全部处理/超期的任务，收敛到 done / expired。
          await reconcileStuckTasks(now);
        } catch (e) {
          // 同上：收敛失败不影响任务抢占。
          logEvent("agent.worker", {
            outcome: "sweep_error",
            job: "task_reconcile",
            message: errorMessage(e),
          });
        }
      }
      // 并发协程共享忙集：同一 owner 同时只跑一条（跨进程还有 DB 的 running 兜底）。
      const task = await claimNextTask(state.busyOwners, `${WORKER_ID}#${slot}`);
      if (task) {
        state.busyOwners.add(task.ownerId);
        try {
          await runAgentTask(task.id);
        } finally {
          state.busyOwners.delete(task.ownerId);
        }
        backoff = POLL_MS;
        continue; // 跑完立刻看下一条，不等轮询间隔
      }
      const woken = await waitForWork(backoff);
      backoff = woken ? POLL_MS : Math.min(backoff * 2, POLL_MAX_MS);
    } catch (e) {
      // 库连不上等基础设施问题：退避后继续（这条路径不进任务事件——
      // 它不属于任何任务；事件与进程日志都留痕）。
      logEvent("agent.worker", {
        outcome: "loop_error",
        message: errorMessage(e),
      });
      // eslint-disable-next-line no-console
      console.warn("[loom][agent] worker 轮询失败：" + errorMessage(e));
      // 基础设施抖动：等一个较长的间隔，但有新任务时仍可被立即唤醒。
      await waitForWork(POLL_MS * 3);
      backoff = POLL_MS;
    }
  }
}

function errorMessage(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 200);
}
