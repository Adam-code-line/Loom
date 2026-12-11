/**
 * A2 验收冒烟（docs/05-对话与Agent/Agent编排方案.md §13-A2）：种子问题文档 → 跑「文档体检」
 * → 签收模型提案 → 确定性覆盖 edit_doc / link_suggestions 签收与 stale → 清理。
 *
 *   npx tsx scripts/agent-a2-smoke.ts            # 默认清理探针数据
 *   npx tsx scripts/agent-a2-smoke.ts --keep     # 保留（去 /tasks 里自己点签收）
 *   npx tsx scripts/agent-a2-smoke.ts --email you@example.com
 *
 * 不依赖独立 worker：直接 claim + runAgentTask（与 worker 同一执行路径）。
 * 所有探针数据带「【A2冒烟】」前缀，且任务 scope 收窄到这三篇——
 * 模型不会碰到真实用户文档。模型产出随轮次波动，断言锁的是结构与代码路径；
 * 签收/失效的确定性分支用合成提案覆盖（不依赖模型当轮判断）。
 */

import process from "node:process";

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

const PREFIX = "【A2冒烟】";

async function main(): Promise<void> {
  const email = arg("--email");
  const keep = process.argv.includes("--keep");

  const { prisma } = await import("../src/lib/db");
  const { docWriteData } = await import("../src/lib/db-mappers");
  const { createDoc } = await import("../src/lib/documents/types");
  const { installSink, resetSink } = await import("../src/lib/observability");
  const { syncDocumentLinks } = await import("../src/lib/wiki/links-sync");

  const events: string[] = [];
  installSink((record) => {
    if (record.event.startsWith("agent.")) {
      events.push(record.event);
      console.log(`[event] ${record.event} ${JSON.stringify(record.fields)}`);
    }
  });

  let failures = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    console.log(`[a2-smoke] ${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failures += 1;
  };

  const createdDocIds = new Set<string>();
  let taskId: string | null = null;

  try {
    const user = email
      ? await prisma.user.findUnique({ where: { email } })
      : await prisma.user.findFirst({ orderBy: { createdAt: "asc" } });
    if (!user) {
      console.error("[a2-smoke] 找不到用户（先在 /login 登录一次，或传 --email）");
      process.exitCode = 1;
      return;
    }
    console.log(`[a2-smoke] owner=${user.email}`);

    // ── 1. 种子三篇问题文档（scope 收窄到它们） ─────────────────
    // C：链接目标 + 编辑目标（只有"无共享"一条特质，不构成孤儿）。
    const docC = createDoc({
      title: `${PREFIX}定价策略`,
      content: "# 定价策略\n\n结论先行：按用量分档。\n",
      tags: ["定价"],
      sourceConversationId: "conv_a2_smoke",
    });
    await prisma.document.create({
      data: { ...docWriteData(docC), ownerId: user.id, docKind: "note" },
    });
    createdDocIds.add(docC.id);

    // A：孤儿（无标签 + 未分类 + 无溯源 + 无共享）+ 幽灵双链。
    const docA = createDoc({
      title: `${PREFIX}定价策略备忘`,
      content: "# 定价策略备忘\n\n散记。参考 [[幽灵主题]] 的讨论。\n",
    });
    await prisma.document.create({
      data: { ...docWriteData(docA), ownerId: user.id },
    });
    createdDocIds.add(docA.id);
    await syncDocumentLinks(docA.id, user.id, docA.content);

    // B：空壳主题页（synthesis 但只有 1 个来源）。
    const docB = createDoc({
      title: `${PREFIX}定价策略综述`,
      content: "# 定价策略综述\n\n汇总定价相关的零散笔记。\n",
      sourceDocIds: [docC.id],
    });
    await prisma.document.create({
      data: { ...docWriteData(docB), ownerId: user.id, docKind: "synthesis" },
    });
    createdDocIds.add(docB.id);

    const ghost = await prisma.documentLink.count({
      where: { sourceId: docA.id, resolved: false },
    });
    console.log(`[a2-smoke] 已种子 3 篇（幽灵出链 ${ghost} 条）`);

    // ── 2. 建 lint_audit 任务并直接执行（与 worker 同一路径） ────
    const { createAgentTask, claimNextTask } = await import("../src/lib/agent/queue");
    const { runAgentTask } = await import("../src/lib/agent/runner");
    const { DEFAULT_GOALS } = await import("../src/lib/agent/types");
    const task = await createAgentTask({
      ownerId: user.id,
      kind: "lint_audit",
      goal: DEFAULT_GOALS.lint_audit ?? "体检我的知识库。",
      scope: { docIds: [docA.id, docB.id, docC.id] },
      budget: { maxSteps: 24, maxTokens: 150_000 },
    });
    taskId = task.id;
    const claimed = await claimNextTask(new Set());
    if (!claimed || claimed.id !== task.id) {
      console.error("[a2-smoke] 抢占失败（已有别的任务在跑？）");
      process.exitCode = 1;
      return;
    }
    console.log(`[a2-smoke] 执行任务 ${task.id}（${task.providerId}/${task.modelId}）…`);
    const startedAt = Date.now();
    await runAgentTask(task.id);

    const settled = await prisma.agentTask.findUnique({ where: { id: task.id } });
    if (!settled) throw new Error("任务行不见了");
    console.log(
      `[a2-smoke] 终态：${settled.status}（${((Date.now() - startedAt) / 1000).toFixed(0)}s）` +
        `\n[a2-smoke] output=${settled.output}` +
        (settled.error ? `\n[a2-smoke] error=${settled.error}` : ""),
    );

    const proposals = await prisma.agentProposal.findMany({
      where: { taskId: task.id },
      orderBy: { createdAt: "asc" },
    });
    const byKind: Record<string, number> = {};
    for (const p of proposals) byKind[p.kind] = (byKind[p.kind] ?? 0) + 1;
    console.log(
      `[a2-smoke] 提案 ${proposals.length} 条：` +
        (Object.entries(byKind)
          .map(([k, n]) => `${k}=${n}`)
          .join(" ") || "（无）"),
    );

    check(
      "任务以 awaiting_review 收尾（体检必有产出）",
      settled.status === "awaiting_review",
      settled.status,
    );

    const { parseProposalPayload } = await import("../src/lib/agent/proposals");
    const { acceptProposal } = await import("../src/lib/agent/review");
    const broken = proposals.filter((p) => parseProposalPayload(p.kind, p.payload) === null);
    check("模型产出的提案负载全部可解析", broken.length === 0, `坏 ${broken.length} 条`);

    const report = proposals.find((p) => {
      if (p.kind !== "new_doc") return false;
      const payload = parseProposalPayload(p.kind, p.payload) as { title?: string } | null;
      return typeof payload?.title === "string" && payload.title.includes("体检");
    });
    check("产出了《体检报告》提案（new_doc，标题含「体检」）", Boolean(report));

    // ── 3. 逐条签收模型提案 ─────────────────────────────────────
    let accepted = 0;
    let stale = 0;
    for (const proposal of proposals) {
      try {
        const outcome = await acceptProposal(proposal.id, user.id);
        if (outcome.status === "accepted") accepted += 1;
        else stale += 1;
        if (outcome.status === "accepted" && outcome.docId) {
          const payload = parseProposalPayload(proposal.kind, proposal.payload);
          if (proposal.kind === "new_doc" && payload && "title" in payload) {
            createdDocIds.add(outcome.docId);
            const doc = await prisma.document.findUnique({
              where: { id: outcome.docId },
              select: { inbox: true, docKind: true, blocks: true },
            });
            const revision = await prisma.documentRevision.findFirst({
              where: { documentId: outcome.docId, note: "AI 提案转正" },
              select: { id: true },
            });
            check(
              `体检报告转正：inbox=false + docKind=analysis + 版本「AI 提案转正」`,
              doc?.inbox === false &&
                doc?.docKind === "analysis" &&
                Boolean(revision) &&
                (doc?.blocks?.length ?? 0) > 0,
              `inbox=${doc?.inbox} docKind=${doc?.docKind} revision=${Boolean(revision)}`,
            );
          }
          if (proposal.kind === "edit_doc" && payload && "newContent" in payload) {
            const doc = await prisma.document.findUnique({
              where: { id: outcome.docId },
              select: { content: true },
            });
            check("模型 edit 提案已整篇应用", doc?.content === payload.newContent);
          }
        }
      } catch (e) {
        check(`提案 ${proposal.kind} 签收不抛错`, false, e instanceof Error ? e.message : String(e));
      }
    }
    console.log(`[a2-smoke] 签收模型提案：accepted=${accepted} stale=${stale}`);

    // ── 3.5 edit_doc 签收（确定性覆盖：服务端填 baseUpdatedAt → 应用全文 + 版本） ──
    const { createAgentProposal } = await import("../src/lib/agent/proposals");
    const cBefore = await prisma.document.findUniqueOrThrow({ where: { id: docC.id } });
    const editedContent = `${cBefore.content}\n## 冒烟补充\n\n按用量分档的边界条件：低于 100 次不计费。\n`;
    const editProposal = await createAgentProposal({
      taskId: task.id,
      ownerId: user.id,
      kind: "edit_doc",
      targetDocId: docC.id,
      // 与工具层同款：服务端从当前行读，模型不抄时间戳。
      baseUpdatedAt: cBefore.updatedAt.getTime(),
      payload: { title: `${PREFIX}定价策略（v2）`, newContent: editedContent },
      rationale: "冒烟：验证 edit_doc 签收路径",
    });
    const editOutcome = await acceptProposal(editProposal.id, user.id);
    if (editOutcome.status === "accepted") {
      accepted += 1;
      const cAfter = await prisma.document.findUnique({
        where: { id: docC.id },
        select: { content: true, title: true, blocks: true, searchText: true },
      });
      const revision = await prisma.documentRevision.findFirst({
        where: { documentId: docC.id, note: "AI 提案转正" },
        select: { id: true },
      });
      check(
        "edit_doc 签收：正文 + 标题已更新，派生列重算，版本「AI 提案转正」",
        cAfter?.content === editedContent &&
          cAfter?.title === `${PREFIX}定价策略（v2）` &&
          (cAfter?.blocks?.length ?? 0) > 0 &&
          // 分词列按词粒度切（"边界条件" → 边界 / 条件），所以断言到词。
          (cAfter?.searchText ?? "").includes("边界") &&
          Boolean(revision),
        `title=${cAfter?.title} revision=${Boolean(revision)}`,
      );
    } else {
      check("edit_doc 合成提案可签收", false, editOutcome.status);
    }

    // ── 3.6 stale：提案生成后文档被改 → 接受标 stale（并发复验） ──
    const aNow = await prisma.document.findUniqueOrThrow({ where: { id: docA.id } });
    const staleEdit = await createAgentProposal({
      taskId: task.id,
      ownerId: user.id,
      kind: "edit_doc",
      targetDocId: docA.id,
      baseUpdatedAt: aNow.updatedAt.getTime(),
      payload: { newContent: `${aNow.content}\n手工补一行。\n` },
      rationale: "冒烟：并发复验（base 已过期）",
    });
    await prisma.document.update({
      where: { id: docA.id },
      data: { content: `${aNow.content}\n别处先改了。\n` },
    });
    const staleOutcome = await acceptProposal(staleEdit.id, user.id);
    check(
      "文档先被改 → edit 接受返回 stale（不回写、不 500）",
      staleOutcome.status === "stale",
      staleOutcome.status,
    );

    // ── 3.7 link_suggestions 签收 + 重复签收 stale（确定性） ──────
    const linkProposal = await createAgentProposal({
      taskId: task.id,
      ownerId: user.id,
      kind: "link_suggestions",
      targetDocId: docC.id,
      payload: { links: [{ targetTitle: `${PREFIX}定价策略综述`, reason: "同主题" }] },
      rationale: "冒烟：验证 related 段合并",
    });
    const linkOutcome = await acceptProposal(linkProposal.id, user.id);
    if (linkOutcome.status === "accepted") accepted += 1;
    const cLinked = await prisma.document.findUnique({
      where: { id: docC.id },
      select: { content: true },
    });
    check(
      "link_suggestions 签收：正文出现「## 相关主题」与 [[目标]]",
      linkOutcome.status === "accepted" &&
        (cLinked?.content ?? "").includes("## 相关主题") &&
        (cLinked?.content ?? "").includes(`[[${PREFIX}定价策略综述]]`),
      linkOutcome.status,
    );
    const dupLink = await createAgentProposal({
      taskId: task.id,
      ownerId: user.id,
      kind: "link_suggestions",
      targetDocId: docC.id,
      payload: { links: [{ targetTitle: `${PREFIX}定价策略综述`, reason: "再来一次" }] },
      rationale: "冒烟：全部已链 → stale",
    });
    const dupOutcome = await acceptProposal(dupLink.id, user.id);
    check(
      "链接全部已在正文 → link 接受返回 stale（不写空改动）",
      dupOutcome.status === "stale",
      dupOutcome.status,
    );

    // ── 3.8 事件与残留 ──────────────────────────────────────────
    const acceptedEvents = events.filter((e) => e === "agent.proposal.accepted").length;
    check(
      "agent.proposal.accepted 事件数与签收数一致（签收率数据源）",
      acceptedEvents === accepted,
      `事件 ${acceptedEvents} / 签收 ${accepted}`,
    );
    const staleEvents = events.filter((e) => e === "agent.proposal.stale").length;
    check(
      "stale 事件已打（体检报告签收率的口径之一）",
      staleEvents >= 2,
      `stale 事件 ${staleEvents} 条`,
    );
    const pendingLeft = await prisma.agentProposal.count({
      where: { taskId: task.id, status: "pending" },
    });
    check("签收后没有残留 pending 提案", pendingLeft === 0, `剩 ${pendingLeft}`);
  } finally {
    resetSink();
    if (keep) {
      console.log("[a2-smoke] --keep：保留探针数据（文档带【A2冒烟】前缀，可手动清理）");
    } else {
      // 清理顺序：文档（含转正新建的，DocumentLink 随源级联删）→ 提案 → 任务。
      if (createdDocIds.size > 0) {
        await prisma.document.deleteMany({ where: { id: { in: [...createdDocIds] } } });
      }
      await prisma.document.deleteMany({ where: { title: { startsWith: PREFIX } } });
      if (taskId) {
        await prisma.agentProposal.deleteMany({ where: { taskId } });
        await prisma.agentTask.deleteMany({ where: { id: taskId } });
      }
      console.log(
        `[a2-smoke] 已清理：文档 ${createdDocIds.size} 份、任务 ${taskId ? 1 : 0} 条`,
      );
    }
    await prisma.$disconnect();
  }

  if (failures > 0) {
    console.error(`[a2-smoke] ${failures} 项断言失败`);
    process.exitCode = 1;
  } else {
    console.log("[a2-smoke] 全部断言通过");
  }
}

void main().catch((e) => {
  console.error("[a2-smoke]", e);
  process.exitCode = 1;
});
