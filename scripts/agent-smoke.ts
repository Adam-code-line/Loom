/**
 * Agent 冒烟脚本（A0 验收工具）：建一条 custom 任务，可等待终态。
 *
 *   pnpm agent:smoke                 # 建任务就走
 *   pnpm agent:smoke --wait          # 建任务并等终态（最多 180s）
 *   pnpm agent:smoke --wait --goal "…" --email you@example.com
 *
 * 需要 worker 在跑：`pnpm agent:worker`（独立进程）或 dev 内嵌（默认开）。
 * 按项目惯例，碰 DB 的路径用脚本实测，不进 verify/（verify 只放纯函数）。
 */

import process from "node:process";

// 与 agent-worker.ts 相同的加载顺序（.env 先、.env.local 覆盖）。
for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* ignore */
  }
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const email = arg("--email");
  const goal =
    arg("--goal") ??
    "列一下我最近更新的文档（最多 10 篇），用一两句话总结库里有什么，然后收尾。";
  const wait = process.argv.includes("--wait");

  const { prisma } = await import("../src/lib/db");
  try {
    const user = email
      ? await prisma.user.findUnique({ where: { email } })
      : await prisma.user.findFirst({ orderBy: { createdAt: "asc" } });
    if (!user) {
      console.error(
        "[agent-smoke] 找不到用户" +
          (email ? `：${email}` : "（库里没有任何用户，先在 /login 登录一次）"),
      );
      process.exitCode = 1;
      return;
    }

    const { createAgentTask } = await import("../src/lib/agent/queue");
    const task = await createAgentTask({
      ownerId: user.id,
      kind: "custom",
      goal,
    });
    console.log(
      `[agent-smoke] 已创建任务 ${task.id}（模型 ${task.providerId}/${task.modelId}，owner=${user.email}）`,
    );

    if (!wait) {
      console.log("[agent-smoke] worker 跑完后看该行；或加 --wait 等终态。");
      return;
    }

    for (let i = 0; i < 180; i += 1) {
      await new Promise((r) => setTimeout(r, 1_000));
      const row = await prisma.agentTask.findUnique({ where: { id: task.id } });
      if (!row) {
        console.error("[agent-smoke] 任务行不见了（被删？）");
        process.exitCode = 1;
        return;
      }
      if (["done", "failed", "awaiting_review", "canceled"].includes(row.status)) {
        console.log(`[agent-smoke] 终态：${row.status}`);
        console.log(`[agent-smoke] output=${row.output}`);
        if (row.error) console.log(`[agent-smoke] error=${row.error}`);
        if (row.status === "failed") process.exitCode = 1;
        return;
      }
    }
    console.error("[agent-smoke] 等待超时（180s），任务可能还在跑；用 pnpm db:studio 看。");
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((e) => {
  console.error("[agent-smoke]", e);
  process.exitCode = 1;
});
