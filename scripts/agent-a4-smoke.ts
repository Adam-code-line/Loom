/**
 * A4 验收冒烟（docs/05-对话与Agent/Agent编排方案.md §13-A4）：同标签三篇 → wiki_compile
 * → 主题页提案（docKind=synthesis，每条结论可追溯）→ 签收转正
 * → 全部提案处理完任务自动收尾 done
 * → 预算耗尽的「部分完成」软着陆 → 清理。
 *
 *   npx tsx scripts/agent-a4-smoke.ts            # 默认清理探针数据
 *   npx tsx scripts/agent-a4-smoke.ts --keep     # 保留（去 /tasks 看主题页提案）
 *
 * 用临时用户隔离：不碰真实用户库，清理即删用户（级联文档/任务/提案/活动）。
 * 模型产出随轮次波动，断言锁结构与代码路径；「部分完成」用 maxTokens=1 的预算
 * 强制预算耗尽（token 检查在第一步流结束后、工具调用处理之前触发，确定性）。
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
  const { createAgentTask } = await import("../src/lib/agent/queue");
  const { createAgentProposal, parseProposalPayload } = await import(
    "../src/lib/agent/proposals"
  );
  const { acceptProposal, rejectProposal } = await import("../src/lib/agent/review");
  const { runAgentTask } = await import("../src/lib/agent/runner");
  const { DEFAULT_GOALS } = await import("../src/lib/agent/types");

  const events: string[] = [];
  installSink((record) => {
    if (record.event.startsWith("agent.")) {
      events.push(record.event);
      console.log(`[event] ${record.event} ${JSON.stringify(record.fields)}`);
    }
  });

  let failures = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    console.log(`[a4-smoke] ${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failures += 1;
  };

  const runTag = Date.now();
  const tempUserIds: string[] = [];

  try {
    // ── 0. 临时用户 + 三篇同标签文档（+ 两篇不成簇的对照） ────────
    const owner = await prisma.user.create({
      data: {
        id: `a4_smoke_owner_${runTag}`,
        email: `a4-smoke-owner-${runTag}@example.invalid`,
        name: "A4 冒烟（主题页编译）",
      },
      select: { id: true },
    });
    tempUserIds.push(owner.id);

    const seeds = [
      {
        title: "定价策略·成本加成法",
        content:
          "# 成本加成定价\n\n先算单位变动成本与分摊固定成本，再叠加目标毛利（通常 30%–40%）。\n" +
          "优点是可解释、财务好审计；缺点是忽略竞争对手与客户价值感知。\n适合成本结构清晰、市场同质化的品类。\n",
      },
      {
        title: "定价策略·竞争对标法",
        content:
          "# 竞争对标定价\n\n以主要竞品的公开报价为锚，结合自身差异化程度上下浮动 10%–20%。\n" +
          "需要持续跟踪竞品调价；价格战期间要设毛利底线，避免被动跟进亏损。\n",
      },
      {
        title: "定价策略·价值定价法",
        content:
          "# 价值定价\n\n从客户可感知价值出发定价：替代方案成本、节省的时间、带来的增量收入。\n" +
          "适合差异化明显的产品；落地需要客户访谈与价值量化，销售侧的 ROI 测算模板是关键。\n",
      },
    ];
    const seedIds: string[] = [];
    for (const [i, seed] of seeds.entries()) {
      const doc = await prisma.document.create({
        data: {
          id: `a4_smoke_doc_${runTag}_${i}`,
          ownerId: owner.id,
          title: seed.title,
          content: seed.content,
          blocks: "[]",
          tags: JSON.stringify(["定价策略"]),
          docKind: "note",
          inbox: false,
        },
        select: { id: true },
      });
      seedIds.push(doc.id);
    }
    // 对照：只有两篇同标签的文档（不成簇），确保聚类门槛在真库语境下也没放宽。
    for (const i of [0, 1]) {
      await prisma.document.create({
        data: {
          id: `a4_smoke_bg_${runTag}_${i}`,
          ownerId: owner.id,
          title: `【A4冒烟】不成簇的对照文档 ${i + 1}`,
          content: `# 对照 ${i + 1}\n\n只有两篇，不满足 ≥3 篇的聚类门槛。\n`,
          blocks: "[]",
          tags: JSON.stringify(["冷门主题"]),
          docKind: "note",
          inbox: false,
        },
      });
    }
    console.log(`[a4-smoke] 临时用户 ${owner.id}；同标签文档 ${seedIds.length} 篇`);

    // ── 1. 编译任务端到端：三篇同主题 → 主题页提案 ─────────────
    const task = await createAgentTask({
      ownerId: owner.id,
      kind: "wiki_compile",
      goal: DEFAULT_GOALS.wiki_compile ?? "编译主题页",
      scope: { docIds: seedIds },
    });
    await prisma.agentTask.update({
      where: { id: task.id },
      data: { status: "running", startedAt: new Date() },
    });
    console.log(`[a4-smoke] 执行编译任务 ${task.id} …`);
    const startedAt = Date.now();
    await runAgentTask(task.id);
    const settled = await prisma.agentTask.findUnique({ where: { id: task.id } });
    console.log(
      `[a4-smoke] 终态：${settled?.status}（${((Date.now() - startedAt) / 1000).toFixed(0)}s）` +
        `\n[a4-smoke] output=${settled?.output}` +
        (settled?.error ? `\n[a4-smoke] error=${settled.error}` : ""),
    );
    check("编译任务以 awaiting_review 收尾", settled?.status === "awaiting_review", settled?.status ?? "null");

    const proposals = await prisma.agentProposal.findMany({
      where: { taskId: task.id },
      orderBy: { createdAt: "asc" },
    });
    const theme = proposals.find((p) => p.kind === "new_doc");
    const themePayload = theme
      ? (parseProposalPayload(theme.kind, theme.payload) as {
          title?: string;
          content?: string;
          docKind?: string;
          sourceDocIds?: string[];
        } | null)
      : null;
    const cited = (themePayload?.sourceDocIds ?? []).filter((id) => seedIds.includes(id));
    check(
      "产出主题页提案（new_doc，docKind=synthesis，sourceDocIds ≥2 篇真实文档）",
      Boolean(themePayload) && themePayload?.docKind === "synthesis" && cited.length >= 2,
      `${themePayload?.title ?? "无"}（来源 ${cited.length} 篇）`,
    );
    const themeContent = themePayload?.content ?? "";
    const citedInBody = seedIds.filter((id) => themeContent.includes(id)).length;
    check(
      "主题页正文可追溯：至少引用 1 个来源 docId",
      citedInBody >= 1,
      `正文中出现 ${citedInBody} 个来源 docId`,
    );

    // ── 2. 签收转正：docKind=synthesis + sourceDocIds + 版本 ────
    if (theme) {
      const outcome = await acceptProposal(theme.id, owner.id);
      if (outcome.status === "accepted" && outcome.docId) {
        const doc = await prisma.document.findUnique({
          where: { id: outcome.docId },
          select: { inbox: true, docKind: true, blocks: true, sourceDocIds: true },
        });
        const revision = await prisma.documentRevision.findFirst({
          where: { documentId: outcome.docId, note: "AI 提案转正" },
          select: { id: true },
        });
        let sourceCount = 0;
        try {
          const parsed: unknown = JSON.parse(doc?.sourceDocIds ?? "[]");
          if (Array.isArray(parsed)) sourceCount = parsed.length;
        } catch {
          /* 保持 0 */
        }
        check(
          "主题页转正：inbox=false + docKind=synthesis + sourceDocIds 落库 + 版本「AI 提案转正」",
          doc?.inbox === false &&
            doc?.docKind === "synthesis" &&
            (doc?.blocks?.length ?? 0) > 0 &&
            sourceCount >= 2 &&
            Boolean(revision),
          `inbox=${doc?.inbox} docKind=${doc?.docKind} source=${sourceCount} revision=${Boolean(revision)}`,
        );
      } else {
        check("主题页提案可签收", false, outcome.status);
      }
    } else {
      check("主题页提案存在（签收路径前）", false, "没有 new_doc 提案");
    }

    // ── 2b. 签收收尾：全部提案处理完 → 任务从 awaiting_review 进 done ──
    const remaining = await prisma.agentProposal.findMany({
      where: { taskId: task.id, status: "pending" },
      select: { id: true },
    });
    for (const row of remaining) {
      await rejectProposal(row.id, owner.id, "冒烟：清理剩余提案以验证任务收尾");
    }
    const closed = await prisma.agentTask.findUnique({ where: { id: task.id } });
    check(
      "全部提案处理完 → 任务自动收进 done（不再挂在进行中）",
      closed?.status === "done",
      `${closed?.status}（剩余待处理 ${remaining.length} 条已拒绝）`,
    );

    // ── 3. 「部分完成」软着陆：maxTokens=1 强制预算耗尽 ─────────
    // token 检查发生在第一步流结束后、工具调用处理之前；先合成一条本任务提案，
    // settle() 会看到 proposals≥1 → awaiting_review + summary「部分完成」。
    const partialTask = await createAgentTask({
      ownerId: owner.id,
      kind: "wiki_compile",
      goal: DEFAULT_GOALS.wiki_compile ?? "编译主题页",
      scope: { docIds: seedIds },
      budget: { maxTokens: 1 },
    });
    await createAgentProposal({
      taskId: partialTask.id,
      ownerId: owner.id,
      kind: "new_doc",
      payload: {
        title: "【A4冒烟】部分完成的主题页",
        content: "# 部分完成\n\n先写到这里。\n",
        tags: ["主题页"],
        docKind: "synthesis",
        sourceDocIds: seedIds.slice(0, 2),
      },
      rationale: "冒烟：验证预算耗尽软着陆",
    });
    await prisma.agentTask.update({
      where: { id: partialTask.id },
      data: { status: "running", startedAt: new Date() },
    });
    console.log(`[a4-smoke] 执行部分完成任务 ${partialTask.id}（maxTokens=1）…`);
    await runAgentTask(partialTask.id);
    const partialSettled = await prisma.agentTask.findUnique({ where: { id: partialTask.id } });
    const partialOutput = (() => {
      try {
        return JSON.parse(partialSettled?.output ?? "{}") as { summary?: string; proposals?: number };
      } catch {
        return {};
      }
    })();
    check(
      "预算耗尽 + 已有提案 → awaiting_review（部分完成，不假装完成也不白烧）",
      partialSettled?.status === "awaiting_review" &&
        (partialOutput.summary ?? "").includes("部分完成"),
      `${partialSettled?.status} summary=${partialOutput.summary ?? "无"}`,
    );
    const partialEvents = events.filter((e) => e === "agent.task.partial").length;
    check("agent.task.partial 事件已打（部分完成可观测）", partialEvents >= 1, `事件 ${partialEvents}`);
  } finally {
    resetSink();
    if (keep) {
      console.log("[a4-smoke] --keep：保留临时用户与数据（id 前缀 a4_smoke_，可手动清理）");
    } else {
      // 删用户级联清空：文档 → 活动流 / 任务 → 提案。
      await prisma.user.deleteMany({ where: { id: { in: tempUserIds } } });
      console.log(`[a4-smoke] 已清理临时用户 ${tempUserIds.length} 个（级联文档/任务/提案/活动）`);
    }
    await prisma.$disconnect();
  }

  if (failures > 0) {
    console.error(`[a4-smoke] ${failures} 项断言失败`);
    process.exitCode = 1;
  } else {
    console.log("[a4-smoke] 全部断言通过");
  }
}

void main().catch((e) => {
  console.error("[a4-smoke]", e);
  process.exitCode = 1;
});
