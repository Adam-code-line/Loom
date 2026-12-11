/**
 * A3 验收冒烟（docs/05-对话与Agent/Agent编排方案.md §13-A3）：调度开关 → 到点建简报任务
 * → 空库日跑简报（不编造）→ 签收转正 → 活动流合流（type=agent）→ 清理。
 *
 *   npx tsx scripts/agent-a3-smoke.ts            # 默认清理探针数据
 *   npx tsx scripts/agent-a3-smoke.ts --keep     # 保留（去 /tasks 看调度任务的产出）
 *
 * 用两个临时用户隔离：不碰真实用户的库与活动流，清理即删用户（级联文档/任务/提案）。
 * 模型产出随轮次波动，断言锁结构与代码路径；"空库不编造"依赖模型遵循提示词，
 * 断言限定在「没有/无新增」词族而非逐字。
 */

import process from "node:process";

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* ignore */
  }
}

const keep = process.argv.includes("--keep");

async function main(): Promise<void> {
  const { prisma } = await import("../src/lib/db");
  const { installSink, resetSink } = await import("../src/lib/observability");
  const { createAgentProposal, parseProposalPayload } = await import(
    "../src/lib/agent/proposals"
  );
  const { acceptProposal } = await import("../src/lib/agent/review");
  const { runAgentTask } = await import("../src/lib/agent/runner");
  const { runScheduledTick } = await import("../src/lib/agent/scheduler");

  const events: string[] = [];
  installSink((record) => {
    if (record.event.startsWith("agent.")) {
      events.push(record.event);
      console.log(`[event] ${record.event} ${JSON.stringify(record.fields)}`);
    }
  });

  let failures = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    console.log(`[a3-smoke] ${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failures += 1;
  };

  const runTag = Date.now();
  const tempUserIds: string[] = [];

  try {
    // ── 0. 临时用户（空库 owner + 活动流接收者） ─────────────────
    const owner = await prisma.user.create({
      data: {
        id: `a3_smoke_owner_${runTag}`,
        email: `a3-smoke-owner-${runTag}@example.invalid`,
        name: "A3 冒烟（空库）",
      },
      select: { id: true },
    });
    tempUserIds.push(owner.id);
    const bystander = await prisma.user.create({
      data: {
        id: `a3_smoke_bystander_${runTag}`,
        email: `a3-smoke-bystander-${runTag}@example.invalid`,
        name: "A3 冒烟（旁观者）",
      },
      select: { id: true },
    });
    tempUserIds.push(bystander.id);
    console.log(`[a3-smoke] 临时用户 owner=${owner.id}`);

    // ── 1. 开关默认关：tick 空转 ────────────────────────────────
    process.env.LOOM_AGENT_AUTO = "0";
    const offFired = await runScheduledTick(new Date(), [owner.id]);
    check("LOOM_AGENT_AUTO=0 时调度空转（不建任何任务）", offFired.length === 0, `fired=${offFired.length}`);

    // ── 2. 开开关 + 00:00 简报时刻：tick 建任务，第二次 tick 去重 ──
    process.env.LOOM_AGENT_AUTO = "1";
    process.env.LOOM_BRIEF_AT = "00:00";
    process.env.LOOM_LINT_AT = "00:00";
    const firstTick = await runScheduledTick(new Date(), [owner.id]);
    const firedKinds = firstTick.map((f) => f.kind);
    check(
      "开开关后 tick 建出 daily_brief（周四不触发体检）",
      firstTick.length === 1 && firedKinds[0] === "daily_brief",
      JSON.stringify(firedKinds),
    );

    const secondTick = await runScheduledTick(new Date(), [owner.id]);
    check("同日第二次 tick 不重复建（按 kind + 当日去重）", secondTick.length === 0, `${secondTick.length}`);

    const firedEvents = events.filter((e) => e === "agent.schedule.fired").length;
    check("agent.schedule.fired 事件已打（调度可观测）", firedEvents === 1, `事件 ${firedEvents}`);

    const scheduledTask = await prisma.agentTask.findFirst({
      where: { ownerId: owner.id, kind: "daily_brief", trigger: "schedule" },
      orderBy: { createdAt: "desc" },
    });
    check(
      "定时任务落库：trigger=schedule + 默认目标",
      Boolean(scheduledTask) && scheduledTask?.status === "queued" && (scheduledTask?.goal ?? "").length > 10,
      scheduledTask?.status,
    );
    if (!scheduledTask) throw new Error("没有定时任务可跑");

    // ── 3. 跑简报（空库日）：产出《今日上下文》且不编造 ─────────
    await prisma.agentTask.update({
      where: { id: scheduledTask.id },
      data: { status: "running", startedAt: new Date() },
    });
    console.log(`[a3-smoke] 执行任务 ${scheduledTask.id}（空库）…`);
    const startedAt = Date.now();
    await runAgentTask(scheduledTask.id);
    const settled = await prisma.agentTask.findUnique({ where: { id: scheduledTask.id } });
    console.log(
      `[a3-smoke] 终态：${settled?.status}（${((Date.now() - startedAt) / 1000).toFixed(0)}s）` +
        `\n[a3-smoke] output=${settled?.output}` +
        (settled?.error ? `\n[a3-smoke] error=${settled.error}` : ""),
    );
    check("简报任务以 awaiting_review 收尾", settled?.status === "awaiting_review", settled?.status ?? "null");

    const proposals = await prisma.agentProposal.findMany({
      where: { taskId: scheduledTask.id },
      orderBy: { createdAt: "asc" },
    });
    const brief = proposals.find((p) => p.kind === "new_doc");
    const briefPayload = brief
      ? (parseProposalPayload(brief.kind, brief.payload) as {
          title?: string;
          content?: string;
          docKind?: string;
        } | null)
      : null;
    const today = new Date();
    const todayLabel = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(
      today.getDate(),
    ).padStart(2, "0")}`;
    check(
      "产出《今日上下文》提案（new_doc，docKind=brief，标题带今天的日期）",
      Boolean(briefPayload) &&
        (briefPayload?.title ?? "").includes("今日上下文") &&
        briefPayload?.docKind === "brief" &&
        (briefPayload?.title ?? "").includes(todayLabel),
      `${briefPayload?.title ?? "无"}（今天 ${todayLabel}）`,
    );
    const briefContent = briefPayload?.content ?? "";
    check(
      "空库日如实说没有新上下文（不编造文档/问题）",
      briefContent.includes("没有") ||
        briefContent.includes("无新增") ||
        briefContent.includes("暂无") ||
        briefContent.includes("无变化"),
      briefContent.slice(0, 80),
    );

    // ── 4. 签收转正：inbox=false + docKind=brief + 版本 ─────────
    if (brief) {
      const outcome = await acceptProposal(brief.id, owner.id);
      if (outcome.status === "accepted" && outcome.docId) {
        const doc = await prisma.document.findUnique({
          where: { id: outcome.docId },
          select: { inbox: true, docKind: true, blocks: true, content: true },
        });
        const revision = await prisma.documentRevision.findFirst({
          where: { documentId: outcome.docId, note: "AI 提案转正" },
          select: { id: true },
        });
        check(
          "简报转正：inbox=false + docKind=brief + blocks 派生 + 版本「AI 提案转正」",
          doc?.inbox === false &&
            doc?.docKind === "brief" &&
            (doc?.blocks?.length ?? 0) > 0 &&
            Boolean(revision),
          `inbox=${doc?.inbox} docKind=${doc?.docKind} revision=${Boolean(revision)}`,
        );
      } else {
        check("简报提案可签收", false, outcome.status);
      }
    } else {
      check("简报提案存在（签收路径前）", false, "没有 new_doc 提案");
    }

    // ── 5. 活动流合流：别人文档上的提案 → owner 收到 type=agent ──
    const sharedDoc = await prisma.document.create({
      data: {
        id: `a3_smoke_doc_${runTag}`,
        ownerId: bystander.id,
        title: "【A3冒烟】旁观者的文档",
        content: "# 旁观者的文档\n\n等待 Agent 建议。\n",
        blocks: "[]",
        docKind: "note",
      },
      select: { id: true },
    });
    await createAgentProposal({
      taskId: scheduledTask.id,
      ownerId: owner.id,
      kind: "tag_suggestions",
      targetDocId: sharedDoc.id,
      payload: { add: ["冒烟"], remove: [] },
      rationale: "冒烟：验证 agent 类型活动流",
    });
    const activity = await prisma.documentActivity.findFirst({
      where: { documentId: sharedDoc.id, type: "agent" },
      select: { actorId: true, targetId: true },
    });
    check(
      "别人文档上的提案写入 type=agent 活动（actor=提案人，target=文档所有者）",
      activity?.actorId === owner.id && activity?.targetId === bystander.id,
      JSON.stringify(activity),
    );

    // 自己的文档不吵自己：同一 owner 上再建一条，不应多出活动行
    const ownDoc = await prisma.document.create({
      data: {
        id: `a3_smoke_own_${runTag}`,
        ownerId: owner.id,
        title: "【A3冒烟】自己的文档",
        content: "# 自己的文档\n",
        blocks: "[]",
        docKind: "note",
      },
      select: { id: true },
    });
    await createAgentProposal({
      taskId: scheduledTask.id,
      ownerId: owner.id,
      kind: "tag_suggestions",
      targetDocId: ownDoc.id,
      payload: { add: ["冒烟"], remove: [] },
      rationale: "冒烟：自己的文档不通知",
    });
    const selfActivity = await prisma.documentActivity.count({
      where: { documentId: ownDoc.id, type: "agent" },
    });
    check("提案目标是自己的文档 → 不产生活动流", selfActivity === 0, `活动 ${selfActivity} 条`);
  } finally {
    resetSink();
    delete process.env.LOOM_AGENT_AUTO;
    if (keep) {
      console.log("[a3-smoke] --keep：保留临时用户与数据（id 前缀 a3_smoke_，可手动清理）");
    } else {
      // 删用户级联清空：文档 → 活动流 / 任务 → 提案。
      await prisma.user.deleteMany({ where: { id: { in: tempUserIds } } });
      console.log(`[a3-smoke] 已清理临时用户 ${tempUserIds.length} 个（级联文档/任务/提案/活动）`);
    }
    await prisma.$disconnect();
  }

  if (failures > 0) {
    console.error(`[a3-smoke] ${failures} 项断言失败`);
    process.exitCode = 1;
  } else {
    console.log("[a3-smoke] 全部断言通过");
  }
}

void main().catch((e) => {
  console.error("[a3-smoke]", e);
  process.exitCode = 1;
});
