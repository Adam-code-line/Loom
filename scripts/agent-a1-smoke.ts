/**
 * A1 验收冒烟（docs/05-对话与Agent/Agent编排方案.md §13-A1）：种子草稿 → 跑「收件箱整理」
 * → 逐条签收 → 验证落库 → 清理。
 *
 *   npx tsx scripts/agent-a1-smoke.ts            # 默认清理探针数据
 *   npx tsx scripts/agent-a1-smoke.ts --keep     # 保留（去 /tasks 里自己点签收）
 *   npx tsx scripts/agent-a1-smoke.ts --email you@example.com
 *
 * 不依赖独立 worker：直接 claim + runAgentTask（与 worker 同一条执行路径，
 * worker 的轮询与租约在 A0 已单独验收过）。所有探针数据带「【A1冒烟】」前缀，
 * 默认跑完即删；被模型新建的文档按 appliedDocId 回收。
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

const PREFIX = "【A1冒烟】";

const DRAFTS: Array<{ title: string; content: string }> = [
  {
    title: `${PREFIX}React 性能优化笔记`,
    content:
      "## 结论\n\n列表卡顿的主因是每次渲染都重建行组件。用 React.memo + 稳定 key，配合 useMemo 缓存派生数据后，滚动帧率从 30 恢复到 58。\n\n## 待试\n\n- 虚拟列表换 @tanstack/virtual\n- 把 Intl.NumberFormat 提到模块级（每帧 new 一次代价不小）",
  },
  {
    title: `${PREFIX}Q4 产品路线会议记录`,
    content:
      "## 参会\n\n产品、前端、后端各一人。\n\n## 决议\n\n1. 12 月聚焦任务台与提案签收（Agent 编排 A1）。\n2. 实时同编推迟到明年 Q1 再评估。\n3. 每周五同步一次进度，例会取消。",
  },
  {
    title: `${PREFIX}PostgreSQL 索引速查`,
    content:
      "## 常用\n\n- GIN 表达式索引：`to_tsvector('simple', search_text)`\n- 部分索引：`WHERE inbox = false`\n- 覆盖索引减少回表\n\n## 注意\n\nregconfig 必须与建索引时逐字一致，否则走不了索引（实测 200ms → 2ms）。",
  },
  {
    title: `${PREFIX}团队周报 2026-11-28`,
    content:
      "本周完成：文档块旁快捷评论（QuickCommentPopover）；修复 DocEditor.inlineBySeq 漏写回。\n下周计划：Agent 编排 A1（收件箱整理 + 任务台）。\n风险：DeepSeek 网关偶发 429，需要退避重试。",
  },
  {
    title: `${PREFIX}客户反馈整理（支付模块）`,
    content:
      "## 高频反馈\n\n1. 支付回调延迟偶发超过 5 分钟，客户希望有补偿重试。\n2. 对账单导出缺少 CSV 格式。\n3. 移动端支付页加载慢（首屏 3.2s）。\n\n优先级建议：回调重试 > 对账单 CSV > 移动端优化。",
  },
  {
    title: `${PREFIX}RAG 检索方案对比`,
    content:
      "## 对比\n\n- 纯向量：召回好但容易漏精确关键词（型号、编号）。\n- 纯 BM25：精确命中强，语义泛化弱。\n- RRF 融合：两路各取 top50 融合，实测综合最优。\n\n结论：保留混合检索，权重暂不动。",
  },
  {
    title: `${PREFIX}下季度招聘计划`,
    content:
      "## 岗位\n\n- 前端 1（偏可视化）\n- 后端 1（偏检索与调度）\n\n## 节奏\n\n12 月开 JD，1 月集中面试，2 月发 offer。预算与 HR 已对齐。",
  },
  {
    title: `${PREFIX}部署故障复盘 2026-11-30`,
    content:
      "## 现象\n\n生产启动后 /api/extensions 500，stderr 报 registerPack undefined。\n\n## 根因\n\n扩展入口 barrel 重新导出 loader，loader 顶层 import @/extensions 成环。\n\n## 修复\n\nbarrel 只导出 types/registry；回归补三条循环依赖守卫。",
  },
  {
    title: `${PREFIX}LLM 提示词工程要点`,
    content:
      "## 经验\n\n1. 示例比规则更有约束力，但要保证示例本身能通过 schema。\n2. 按需注入：只给本轮可能用到的签名，避免清单膨胀。\n3. 静默路径必须打事件（解析失败、校验失败、预取没命中）。",
  },
  {
    title: `${PREFIX}个人读书笔记：深度工作`,
    content:
      "## 摘录\n\n深度工作 = 在无干扰状态下专注进行职业活动，使认知能力达到极限。\n\n## 行动\n\n- 每天 9:00–11:00 关闭 IM，只做一件事。\n- 用仪式感启动：同一杯咖啡、同一张歌单。",
  },
];

function plain(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

async function main(): Promise<void> {
  const email = arg("--email");
  const keep = process.argv.includes("--keep");

  const { prisma } = await import("../src/lib/db");
  const { docWriteData } = await import("../src/lib/db-mappers");
  const { createDoc } = await import("../src/lib/documents/types");
  const { installSink, resetSink } = await import("../src/lib/observability");

  const events: string[] = [];
  installSink((record) => {
    if (record.event.startsWith("agent.")) {
      events.push(record.event);
      console.log(`[event] ${record.event} ${JSON.stringify(record.fields)}`);
    }
  });

  let failures = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    console.log(`[a1-smoke] ${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failures += 1;
  };

  const createdDocIds = new Set<string>();
  const createdFolderIds: string[] = [];
  let taskId: string | null = null;

  try {
    const user = email
      ? await prisma.user.findUnique({ where: { email } })
      : await prisma.user.findFirst({ orderBy: { createdAt: "asc" } });
    if (!user) {
      console.error("[a1-smoke] 找不到用户（先在 /login 登录一次，或传 --email）");
      process.exitCode = 1;
      return;
    }
    console.log(`[a1-smoke] owner=${user.email}`);

    // ── 1. 种子：10 份草稿 + 两个目录（移动提案的落点） ─────────
    const folder = await prisma.folder.create({
      data: { ownerId: user.id, name: `${PREFIX}资料` },
    });
    const child = await prisma.folder.create({
      data: { ownerId: user.id, name: `${PREFIX}归档`, parentId: folder.id },
    });
    createdFolderIds.push(child.id, folder.id);

    for (const draft of DRAFTS) {
      const doc = createDoc({ title: draft.title, content: draft.content, inbox: true });
      await prisma.document.create({
        data: { ...docWriteData(doc), ownerId: user.id },
      });
      createdDocIds.add(doc.id);
    }
    console.log(`[a1-smoke] 已种子 ${DRAFTS.length} 份草稿 + 2 个目录`);

    // ── 2. 建任务并直接执行（与 worker 同一执行路径） ───────────
    const { createAgentTask, claimNextTask } = await import("../src/lib/agent/queue");
    const { runAgentTask } = await import("../src/lib/agent/runner");
    const { DEFAULT_GOALS } = await import("../src/lib/agent/types");
    const task = await createAgentTask({
      ownerId: user.id,
      kind: "inbox_triage",
      goal: DEFAULT_GOALS.inbox_triage ?? "整理我的收件箱草稿。",
      budget: { maxSteps: 24, maxTokens: 150_000 },
    });
    taskId = task.id;
    const claimed = await claimNextTask(new Set());
    if (!claimed || claimed.id !== task.id) {
      console.error("[a1-smoke] 抢占失败（已有别的任务在跑？）");
      process.exitCode = 1;
      return;
    }
    console.log(`[a1-smoke] 执行任务 ${task.id}（${task.providerId}/${task.modelId}）…`);
    const startedAt = Date.now();
    await runAgentTask(task.id);

    const settled = await prisma.agentTask.findUnique({ where: { id: task.id } });
    if (!settled) throw new Error("任务行不见了");
    console.log(
      `[a1-smoke] 终态：${settled.status}（${((Date.now() - startedAt) / 1000).toFixed(0)}s）` +
        `\n[a1-smoke] output=${settled.output}` +
        (settled.error ? `\n[a1-smoke] error=${settled.error}` : ""),
    );

    const proposals = await prisma.agentProposal.findMany({
      where: { taskId: task.id },
      orderBy: { createdAt: "asc" },
    });
    const byKind: Record<string, number> = {};
    for (const p of proposals) byKind[p.kind] = (byKind[p.kind] ?? 0) + 1;
    console.log(
      `[a1-smoke] 提案 ${proposals.length} 条：` +
        Object.entries(byKind)
          .map(([k, n]) => `${k}=${n}`)
          .join(" ") || "（无）",
    );

    check(
      "任务以 awaiting_review 收尾（有提案等待签收）",
      settled.status === "awaiting_review",
      settled.status,
    );
    check(
      "10 份草稿整理出提案（≥5 条，宁少勿滥的工程缓冲）",
      proposals.length >= 5,
      `实际 ${proposals.length} 条`,
    );
    check(
      "标签与移动提案至少各一条（new_doc 视内容而定，可为 0——不许为凑数硬造）",
      Boolean(byKind.tag_suggestions) && Boolean(byKind.move),
      JSON.stringify(byKind),
    );

    // ── 3. 逐条签收 ───────────────────────────────────────────
    const { acceptProposal } = await import("../src/lib/agent/review");
    const { parseProposalPayload } = await import("../src/lib/agent/proposals");
    const { parseStringArray } = await import("../src/lib/db-mappers");
    let accepted = 0;
    let stale = 0;
    for (const proposal of proposals) {
      const outcome = await acceptProposal(proposal.id, user.id);
      if (outcome.status === "accepted") accepted += 1;
      else stale += 1;

      if (outcome.status !== "accepted") continue;
      const payload = parseProposalPayload(proposal.kind, proposal.payload);
      if (!payload) {
        check(`提案 ${proposal.kind} 负载可解析`, false);
        continue;
      }
      if (proposal.kind === "new_doc" && "title" in payload) {
        const docId = outcome.docId!;
        createdDocIds.add(docId);
        const doc = await prisma.document.findUnique({
          where: { id: docId },
          select: { inbox: true, title: true, tags: true, blocks: true },
        });
        const revision = await prisma.documentRevision.findFirst({
          where: { documentId: docId, note: "AI 提案转正" },
          select: { id: true },
        });
        check(
          `new_doc 转正：《${payload.title}》inbox=false + 版本「AI 提案转正」`,
          Boolean(doc) && doc!.inbox === false && Boolean(revision) && doc!.blocks.length > 0,
          `inbox=${doc?.inbox} revision=${Boolean(revision)}`,
        );
      }
      if (proposal.kind === "tag_suggestions" && "add" in payload && outcome.docId) {
        const doc = await prisma.document.findUnique({
          where: { id: outcome.docId },
          select: { tags: true, searchText: true },
        });
        const tags = new Set(parseStringArray(doc?.tags ?? "[]"));
        const missing = payload.add.filter((tag) => !tags.has(tag.toLowerCase()));
        const stillThere = payload.remove.filter((tag) => tags.has(tag.toLowerCase()));
        check(
          `tag_suggestions 已应用（+${payload.add.length} / -${payload.remove.length}）`,
          missing.length === 0 && stillThere.length === 0 && Boolean(doc?.searchText),
          `缺 ${missing.join(",") || "无"}；未移除 ${stillThere.join(",") || "无"}`,
        );
      }
      if (proposal.kind === "move" && "folderId" in payload && outcome.docId) {
        const doc = await prisma.document.findUnique({
          where: { id: outcome.docId },
          select: { folderId: true },
        });
        check(
          `move 已应用（→ ${payload.folderId ?? "根目录"}）`,
          doc?.folderId === payload.folderId,
          `实际 ${doc?.folderId ?? "null"}`,
        );
      }
    }
    console.log(`[a1-smoke] 签收：accepted=${accepted} stale=${stale}`);

    // ── 3.5 new_doc 签收路径（确定性覆盖：模型本轮判断无需新建，但代码路径
    //    必须验——「接受即转正 + 版本快照」是拍板②的硬要求） ──────────
    const { createAgentProposal } = await import("../src/lib/agent/proposals");
    const synthetic = await createAgentProposal({
      taskId: task.id,
      ownerId: user.id,
      kind: "new_doc",
      payload: {
        title: `${PREFIX}整理汇总（签收路径验证）`,
        content: "## 汇总\n\n本页由冒烟脚本创建，验证 new_doc 签收后直接转正。",
        tags: ["冒烟", "验证"],
        sourceDocIds: [],
      },
      rationale: "冒烟：验证 new_doc 接受即转正",
    });
    const syntheticOutcome = await acceptProposal(synthetic.id, user.id);
    if (syntheticOutcome.status === "accepted" && syntheticOutcome.docId) {
      accepted += 1;
      createdDocIds.add(syntheticOutcome.docId);
      const doc = await prisma.document.findUnique({
        where: { id: syntheticOutcome.docId },
        select: { inbox: true, docKind: true, tags: true },
      });
      const revision = await prisma.documentRevision.findFirst({
        where: { documentId: syntheticOutcome.docId, note: "AI 提案转正" },
        select: { id: true },
      });
      check(
        "new_doc 接受即转正：inbox=false + tags 已写入 + 版本「AI 提案转正」",
        doc?.inbox === false &&
          (doc?.tags ?? "").includes("冒烟") &&
          Boolean(revision),
        `inbox=${doc?.inbox} tags=${doc?.tags} revision=${Boolean(revision)}`,
      );
    } else {
      check("new_doc 合成提案可签收", false, syntheticOutcome.status);
    }

    // ── 3.6 stale 路径（确定性）：提案生成后目标被删 → 接受返回 stale ──
    const victim = createDoc({
      title: `${PREFIX}临时（stale 验证）`,
      content: "删掉我。",
      inbox: true,
    });
    await prisma.document.create({ data: { ...docWriteData(victim), ownerId: user.id } });
    const staleProposal = await createAgentProposal({
      taskId: task.id,
      ownerId: user.id,
      kind: "tag_suggestions",
      targetDocId: victim.id,
      payload: { add: ["x"], remove: [] },
      rationale: "冒烟：stale 路径",
    });
    await prisma.document.deleteMany({ where: { id: victim.id } });
    const staleOutcome = await acceptProposal(staleProposal.id, user.id);
    check(
      "目标文档已被删 → 接受返回 stale（合法终态，不是 500）",
      staleOutcome.status === "stale",
      staleOutcome.status,
    );

    const acceptedEvents = events.filter((e) => e === "agent.proposal.accepted").length;
    check(
      "agent.proposal.accepted 事件数与签收数一致（签收率数据源）",
      acceptedEvents === accepted,
      `事件 ${acceptedEvents} / 签收 ${accepted}`,
    );
    const pendingLeft = await prisma.agentProposal.count({
      where: { taskId: task.id, status: "pending" },
    });
    check("签收后没有残留 pending 提案", pendingLeft === 0, `剩 ${pendingLeft}`);
  } finally {
    resetSink();
    if (keep) {
      console.log("[a1-smoke] --keep：保留探针数据（草稿带【A1冒烟】前缀，可手动清理）");
    } else {
      // 清理顺序：文档（含转正新建的）→ 目录（子先父后）→ 提案 → 任务。
      if (createdDocIds.size > 0) {
        await prisma.document.deleteMany({ where: { id: { in: [...createdDocIds] } } });
      }
      await prisma.document.deleteMany({ where: { title: { startsWith: PREFIX } } });
      for (const id of createdFolderIds) {
        await prisma.folder.deleteMany({ where: { id } });
      }
      if (taskId) {
        await prisma.agentProposal.deleteMany({ where: { taskId } });
        await prisma.agentTask.deleteMany({ where: { id: taskId } });
      }
      console.log(
        `[a1-smoke] 已清理：文档 ${createdDocIds.size} 份、目录 ${createdFolderIds.length} 个、任务 ${taskId ? 1 : 0} 条`,
      );
    }
    await prisma.$disconnect();
  }

  if (failures > 0) {
    console.error(`[a1-smoke] ${failures} 项断言失败`);
    process.exitCode = 1;
  } else {
    console.log("[a1-smoke] 全部断言通过");
  }
}

void main().catch((e) => {
  console.error("[a1-smoke]", e);
  process.exitCode = 1;
});
