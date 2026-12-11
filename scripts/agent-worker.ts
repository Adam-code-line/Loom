/**
 * Agent worker 独立进程（生产默认形态，docs/05-对话与Agent/Agent编排方案.md §5.2）。
 *
 *   pnpm agent:worker
 *
 * 两处顺序敏感：
 * 1. `process.loadEnvFile()` 必须在**任何应用模块被 import 之前**执行——
 *    `lib/db.ts` 在模块求值时就读取 DATABASE_URL，晚一步就读到空值。
 *    所以 worker 模块走 main() 里的动态 import，不能用顶层 import。
 * 2. 收到 SIGINT/SIGTERM 只"请求停止"，让正在跑的任务收尾；
 *    3 秒后仍未退出才强制 exit（防止卡在长任务里关不掉）。
 */

import process from "node:process";

// 顺序模仿 Next 的优先级（.env.local 覆盖 .env）；两个都要，
// DATABASE_URL 在 .env、供应商 Key 在 .env.local（见 context-status.ts 先例）。
for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* 缺文件时靠已有环境变量 */
  }
}

async function main(): Promise<void> {
  const { startAgentWorker, stopAgentWorker } = await import(
    "../src/lib/agent/worker"
  );
  startAgentWorker();
  console.log("[loom][agent] worker 已启动（轮询 5s，租约清理 60s）。Ctrl-C 退出。");

  const shutdown = () => {
    console.log("[loom][agent] 收到退出信号：停止领取新任务，当前任务跑完后退出。");
    stopAgentWorker();
    setTimeout(() => process.exit(0), 3_000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void main().catch((e) => {
  console.error("[loom][agent] worker 启动失败：", e);
  process.exitCode = 1;
});
