import Link from "next/link";
import { redirect } from "next/navigation";

import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { ProposalReview, type PendingProposalView } from "@/components/tasks/ProposalReview";
import {
  StaleProposalList,
  type StaleProposalItem,
} from "@/components/tasks/StaleProposalList";
import { SuggestionBar, type TaskSuggestion } from "@/components/tasks/SuggestionBar";
import { TaskAutoRefresh } from "@/components/tasks/TaskAutoRefresh";
import { TaskCancelButton } from "@/components/tasks/TaskCancelButton";
import { TaskComposer } from "@/components/tasks/TaskComposer";
import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { folderPath } from "@/lib/documents/folders";
import { sessionUser } from "@/lib/session";
import { formatRelativeTime } from "@/lib/format";
import { uncoveredClusters } from "@/lib/agent/clusters";
import {
  KIND_LABELS,
  PROPOSAL_KIND_LABELS,
  parseBudget,
  parseJsonObject,
  type ProposalKind,
  type TaskKind,
  type TaskStats,
} from "@/lib/agent/types";
import {
  parseProposalPayload,
  type MergePayload,
  type NewDocPayload,
} from "@/lib/agent/proposals";
import { toPendingProposalView } from "@/lib/agent/views";

/**
 * 任务台 /tasks（docs/Agent编排方案.md §7.4，A1）。
 *
 * 整页 RSC 直读库（与 /docs 同一取舍）。这一页回答三个问题：
 *   1. **Agent 整理出什么了**——待签收提案（按类型分组，new_doc 逐条预览，
 *      标签/移动可批量）；
 *   2. **任务跑到哪了**——进行中的任务与步骤进度（output.stats vs 预算）；
 *   3. **我的库现在什么状态**——收件箱存量与本周签收率。
 *
 * 写库动作只发生在签收（review.ts 的原子抢占）；页面本身没有副作用。
 */
export const dynamic = "force-dynamic";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;
const INBOX_SUGGEST_MIN = 5;
const SHELL_TOPIC_SUGGEST_MIN = 3;
/** 完整 diff 的行数上限：超过才标 truncated（正常提案远小于此）。 */
const MAX_DIFF_LINES = 2000;

const STATUS_LABELS: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  awaiting_review: "待签收",
  done: "已完成",
  failed: "失败",
  canceled: "已取消",
};

const ACTIVE_STATUSES = new Set(["queued", "running", "awaiting_review"]);

interface TaskView {
  id: string;
  kindLabel: string;
  status: string;
  goal: string;
  createdLabel: string;
  error: string | null;
  summary: string | null;
  proposals: number;
  steps: number;
  stepLimit: number;
  tokens: number;
  ms: number;
  pendingProposals: number;
}

export default async function TasksPage() {
  const user = await sessionUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent("/tasks")}`);
  }

  const [
    pendingRows,
    tasks,
    inboxCount,
    folderRows,
    reviewedWeek,
    pendingByTask,
    lastLint,
    shellTopics,
    compileDocs,
    staleRows,
    reviewedMonth,
    editedAccepted,
  ] = await Promise.all([
      prisma.agentProposal.findMany({
        where: { ownerId: user.id, status: "pending" },
        orderBy: { createdAt: "asc" },
        take: 100,
      }),
      prisma.agentTask.findMany({
        where: { ownerId: user.id },
        orderBy: { createdAt: "desc" },
        take: 30,
      }),
      prisma.document.count({ where: { ownerId: user.id, inbox: true } }),
      prisma.folder.findMany({
        where: { ownerId: user.id },
        select: { id: true, name: true, parentId: true, order: true },
      }),
      prisma.agentProposal.groupBy({
        by: ["status"],
        where: { ownerId: user.id, reviewedAt: { gte: new Date(Date.now() - WEEK_MS) } },
        _count: { _all: true },
      }),
      prisma.agentProposal.groupBy({
        by: ["taskId"],
        where: { ownerId: user.id, status: "pending" },
        _count: { _all: true },
      }),
      // 建议条信号②：上次体检（跑完产提案的都算）。
      prisma.agentTask.findFirst({
        where: {
          ownerId: user.id,
          kind: "lint_audit",
          status: { in: ["done", "awaiting_review"] },
        },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      }),
      // 建议条信号③：空壳主题页（synthesis 且来源 ≤1）——sourceDocIds 是 JSON
      // 字符串列，SQL 里没法数元素，取候选集后在 JS 里过滤（封顶 500）。
      // tags 同时服务信号④（哪些簇已被主题页覆盖）。
      prisma.document.findMany({
        where: { ownerId: user.id, docKind: "synthesis", inbox: false },
        select: { sourceDocIds: true, tags: true, updatedAt: true },
        take: 500,
      }),
      // 建议条信号④（供给侧，A4 补）：可编译主题簇的素材——非草稿全量取候选，
      // 聚簇在 JS 里做（clusterByTags 上限 8 簇 / 每簇 10 篇，500 篇足够覆盖）。
      prisma.document.findMany({
        where: { ownerId: user.id, inbox: false },
        select: { id: true, title: true, tags: true, aiTags: true, updatedAt: true },
        take: 500,
      }),
      // 失效 / 被取代的提案（B2）：给"重跑 / 清理"两个出口。
      prisma.agentProposal.findMany({
        where: { ownerId: user.id, status: { in: ["stale", "superseded"] } },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      // 质量指标（B2）：近 30 天签收结构。
      prisma.agentProposal.groupBy({
        by: ["status"],
        where: { ownerId: user.id, reviewedAt: { gte: new Date(Date.now() - MONTH_MS) } },
        _count: { _all: true },
      }),
      prisma.agentProposal.count({
        where: {
          ownerId: user.id,
          status: "accepted",
          editedAtReview: true,
          reviewedAt: { gte: new Date(Date.now() - MONTH_MS) },
        },
      }),
    ]);

  // 目标文档标题：只查**当前仍可见**的（提案生成后被撤权的，标题也不该再露出来）。
  // content 给 edit 提案算 diff（典型待签收是几十条，正文只在需要时拼片段）。
  const vis = await loadVisibility(user.id);
  const targetIds = [
    ...new Set(
      [...pendingRows, ...staleRows]
        .map((row) => row.targetDocId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  // 合并提案的来源不是 targetDocId，单独收集标题（审阅时要知道合并了哪几篇）。
  const mergeSourceIds = pendingRows
    .filter((row) => row.kind === "merge")
    .flatMap((row) => {
      const payload = parseProposalPayload(row.kind, row.payload) as MergePayload | null;
      return payload?.sourceDocIds ?? [];
    });
  const docLookupIds = [...new Set([...targetIds, ...mergeSourceIds])];
  const targetDocs = docLookupIds.length
    ? await prisma.document.findMany({
        where: { AND: [{ id: { in: docLookupIds } }, docVisibleWhere(vis)] },
        select: { id: true, title: true, content: true },
      })
    : [];
  const docById = new Map(targetDocs.map((doc) => [doc.id, doc]));
  const docTitleById = new Map(targetDocs.map((doc) => [doc.id, doc.title]));

  // 主题页增量维护（B3）：来源文档比主题页新 → 建议重新编译（复用 semantics 的时间戳思路）。
  const synthSourceIds = [
    ...new Set(shellTopics.flatMap((doc) => parseStringArray(doc.sourceDocIds))),
  ];
  const synthSources = synthSourceIds.length
    ? await prisma.document.findMany({
        where: { id: { in: synthSourceIds }, ownerId: user.id },
        select: { id: true, updatedAt: true },
      })
    : [];
  const sourceUpdatedAt = new Map(synthSources.map((doc) => [doc.id, doc.updatedAt.getTime()]));
  const staleSynthesisCount = shellTopics.filter((doc) =>
    parseStringArray(doc.sourceDocIds).some(
      (sourceId) => (sourceUpdatedAt.get(sourceId) ?? 0) > doc.updatedAt.getTime(),
    ),
  ).length;

  // 提案行的任务语境（任务可能已不在最近 30 条里，单独查一次）。
  const proposalTaskIds = [...new Set(pendingRows.map((row) => row.taskId))];
  const proposalTasks = proposalTaskIds.length
    ? await prisma.agentTask.findMany({
        where: { id: { in: proposalTaskIds }, ownerId: user.id },
        select: { id: true, kind: true, goal: true },
      })
    : [];
  const taskById = new Map(proposalTasks.map((task) => [task.id, task]));

  const folderPathOf = (id: string | null): string =>
    id
      ? folderPath(folderRows, id)
          .map((node) => node.name)
          .join("/")
      : "";

  // 审阅视图模型（B2 抽出，与 /tasks/[id] 共用同一个映射）。
  const pendingViews: PendingProposalView[] = pendingRows.map((row) =>
    toPendingProposalView({
      row,
      task: taskById.get(row.taskId),
      doc: row.targetDocId ? docById.get(row.targetDocId) : undefined,
      folderPathOf,
      docTitleOf: (docId) => docById.get(docId)?.title,
      maxDiffLines: MAX_DIFF_LINES,
    }),
  );

  const pendingCountByTask = new Map(
    pendingByTask.map((group) => [group.taskId, group._count._all]),
  );

  const taskViews: TaskView[] = tasks.map((task) => {
    const budget = parseBudget(task.budget, task.kind as TaskKind);
    const output = parseJsonObject(task.output);
    const stats = (output.stats ?? {}) as Partial<TaskStats>;
    return {
      id: task.id,
      kindLabel: KIND_LABELS[task.kind as TaskKind] ?? task.kind,
      status: task.status,
      goal: task.goal,
      createdLabel: formatRelativeTime(task.createdAt.getTime()),
      error: task.error,
      summary: typeof output.summary === "string" ? output.summary : null,
      proposals: typeof output.proposals === "number" ? output.proposals : 0,
      steps: stats.steps ?? 0,
      stepLimit: budget.maxSteps,
      tokens: stats.tokens ?? 0,
      ms: stats.ms ?? 0,
      pendingProposals: pendingCountByTask.get(task.id) ?? 0,
    };
  });

  const activeTasks = taskViews.filter((task) => ACTIVE_STATUSES.has(task.status));
  const archivedTasks = taskViews.filter((task) => !ACTIVE_STATUSES.has(task.status));
  const hasRunning = taskViews.some((task) => task.status === "running" || task.status === "queued");

  const reviewedTotal = reviewedWeek.reduce((sum, row) => sum + row._count._all, 0);
  const acceptedTotal = reviewedWeek.find((row) => row.status === "accepted")?._count._all ?? 0;
  const weekRate = reviewedTotal > 0 ? Math.round((acceptedTotal / reviewedTotal) * 100) : null;

  // ── 失效提案（B2）：给"重跑 / 清理"两个出口 ──
  const staleItems: StaleProposalItem[] = staleRows.map((row) => {
    const payload = parseProposalPayload(row.kind, row.payload);
    let title = row.targetDocId ? (docTitleById.get(row.targetDocId) ?? "") : "";
    if (payload && row.kind === "new_doc") title = (payload as NewDocPayload).title;
    return {
      id: row.id,
      kindLabel: PROPOSAL_KIND_LABELS[row.kind as ProposalKind] ?? row.kind,
      title: title || "（无标题）",
      timeLabel: formatRelativeTime(row.createdAt.getTime()),
    };
  });

  // ── 质量指标（B2）：近 30 天接受率 / 失效率 / 接受时被编辑比例 ──
  const monthTotal = reviewedMonth.reduce((sum, row) => sum + row._count._all, 0);
  const monthAccepted = reviewedMonth.find((row) => row.status === "accepted")?._count._all ?? 0;
  const monthStale = reviewedMonth.find((row) => row.status === "stale")?._count._all ?? 0;
  const monthRate = monthTotal > 0 ? Math.round((monthAccepted / monthTotal) * 100) : null;
  const staleRate = monthTotal > 0 ? Math.round((monthStale / monthTotal) * 100) : null;
  const editedRate =
    monthAccepted > 0 ? Math.round((editedAccepted / monthAccepted) * 100) : null;
  const finishedTasks = taskViews.filter(
    (task) => (task.status === "done" || task.status === "awaiting_review") && task.ms > 0,
  );
  const avgMs =
    finishedTasks.length > 0
      ? Math.round(finishedTasks.reduce((sum, task) => sum + task.ms, 0) / finishedTasks.length)
      : null;

  // 建议条（方案 §11，A3 + A4 补的供给侧信号）：四个信号现算，不在后台维护待办表。
  const suggestions: TaskSuggestion[] = [];
  if (inboxCount >= INBOX_SUGGEST_MIN) {
    suggestions.push({
      kind: "inbox_triage",
      label: `收件箱积了 ${inboxCount} 份草稿`,
      hint: "让 Agent 为草稿建议标签与目录，产出提案等你签收",
    });
  }
  const lintAgeDays = lastLint
    ? Math.floor((Date.now() - lastLint.createdAt.getTime()) / (24 * 60 * 60 * 1000))
    : null;
  if (lintAgeDays === null || lintAgeDays > 7) {
    suggestions.push({
      kind: "lint_audit",
      label: lintAgeDays === null ? "还没有跑过体检" : `距上次体检已 ${lintAgeDays} 天`,
      hint: "六类规则全库扫描，产出体检报告与修复提案",
    });
  }
  const shellTopicCount = shellTopics.filter(
    (doc) => parseStringArray(doc.sourceDocIds).length <= 1,
  ).length;
  if (shellTopicCount >= SHELL_TOPIC_SUGGEST_MIN) {
    suggestions.push({
      kind: "lint_audit",
      label: `${shellTopicCount} 个主题页缺来源`,
      hint: "体检会把这些空壳主题列进报告，并给出补链建议",
    });
  }
  // 信号④（供给侧，A4 补）：素材已成簇但还没有主题页。取代需求侧的"检索反复
  // 命中"统计——后者依赖流量，库小的时候永远等不到数（方案 §八）。
  const compilable = uncoveredClusters(
    compileDocs.map((doc) => ({
      id: doc.id,
      title: doc.title,
      tags: [...parseStringArray(doc.tags), ...parseStringArray(doc.aiTags)],
      updatedAt: doc.updatedAt.getTime(),
    })),
    shellTopics.flatMap((doc) => parseStringArray(doc.tags)),
  );
  if (compilable.length > 0) {
    const top = compilable[0];
    suggestions.push({
      kind: "wiki_compile",
      label:
        compilable.length === 1
          ? `「${top.tag}」可编译主题页`
          : `${compilable.length} 个主题可编译`,
      hint: `「${top.tag}」等簇同标签 ≥3 篇且还没有主题页——编译后检索优先命中编译知识，不依赖流量`,
    });
  }
  // 主题页增量维护（B3）：来源有更新，主题页就"过期"了——建议增量重编译。
  if (staleSynthesisCount > 0) {
    suggestions.push({
      kind: "wiki_compile",
      label: `${staleSynthesisCount} 个主题页已过期`,
      hint: "来源文档有更新——重新编译会把最新结论并入主题页，保留人工内容",
    });
  }

  return (
    <AppShell>
      <AppHeader
        back={{ href: "/", title: "回到首页" }}
        logo
        title="任务台"
        titleExtra={
          <span className="shrink-0 text-xs text-muted-foreground">
            {pendingViews.length > 0 ? `${pendingViews.length} 条待签收` : "全部已处理"}
          </span>
        }
      />
      <TaskAutoRefresh active={hasRunning} />

      <main className="mx-auto max-w-6xl px-4 py-8">
        {/* 库的当前状态：三个数回答"值不值得现在跑一轮整理" */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatCard label="待签收提案" value={String(pendingViews.length)} hint="签收后才落库" />
          <StatCard
            label="收件箱草稿"
            value={String(inboxCount)}
            hint={inboxCount > 0 ? "可交给收件箱整理" : "暂无草稿"}
          />
          <StatCard
            label="本周签收率"
            value={weekRate === null ? "—" : `${weekRate}%`}
            hint={reviewedTotal > 0 ? `近 7 天处理 ${reviewedTotal} 条` : "近 7 天没有签收记录"}
          />
          <StatCard
            label="进行中任务"
            value={String(taskViews.filter((t) => t.status === "running" || t.status === "queued").length)}
            hint={hasRunning ? "每 5s 自动刷新" : "空闲"}
          />
        </div>

        {suggestions.length > 0 ? (
          <div className="mt-4">
            <SuggestionBar suggestions={suggestions} />
          </div>
        ) : null}

        <div className="mt-6">
          <TaskComposer inboxCount={inboxCount} />
        </div>

        {/* 任务优先（B2）：先看"Agent 在干什么 / 干过什么"，再看产出。 */}
        <section className="mt-8">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">任务</h2>
            <span className="text-3xs text-muted-foreground">
              {activeTasks.length} 进行中 · {archivedTasks.length} 历史
            </span>
          </div>
          {taskViews.length === 0 ? (
            <p className="mt-3 rounded-xl border border-dashed border-foreground/15 px-3 py-6 text-center text-xs text-muted-foreground">
              还没有任务记录。用上面的模板或一句话让 Agent 开始整理。
            </p>
          ) : (
            <ul className="mt-3 grid gap-2 md:grid-cols-2">
              {[...activeTasks, ...archivedTasks].map((task) => (
                <TaskCard key={task.id} task={task} />
              ))}
            </ul>
          )}
        </section>

        <section id="review" className="mt-10">
          <h2 className="text-lg font-semibold tracking-tight text-foreground">待签收</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            AI 的整理结果先落成提案，你点了接受才写进文档库——Agent 永远不直接改定稿。
            new_doc / edit_doc 可以先改标题与正文再签收。
          </p>
          <div className="mt-4">
            <ProposalReview proposals={pendingViews} />
          </div>
        </section>

        <section className="mt-10">
          <h2 className="text-lg font-semibold tracking-tight text-foreground">质量</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            近 30 天的签收结构。「接受时被编辑」越高，说明提案越需要人改——是提示词与工具面最该看的一个数。
          </p>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard
              label="30 天接受率"
              value={monthRate === null ? "—" : `${monthRate}%`}
              hint={monthTotal > 0 ? `处理 ${monthTotal} 条` : "近 30 天没有签收记录"}
            />
            <StatCard
              label="失效率"
              value={staleRate === null ? "—" : `${staleRate}%`}
              hint={monthStale > 0 ? `${monthStale} 条因目标变更失效` : "没有失效提案"}
            />
            <StatCard
              label="接受时被编辑"
              value={editedRate === null ? "—" : `${editedRate}%`}
              hint={monthAccepted > 0 ? `${editedAccepted}/${monthAccepted} 条被改过` : "近 30 天没有接受记录"}
            />
            <StatCard
              label="平均任务耗时"
              value={formatDuration(avgMs)}
              hint={finishedTasks.length > 0 ? `${finishedTasks.length} 个已完成任务` : "暂无样本"}
            />
          </div>
        </section>

        <div className="mt-10">
          <StaleProposalList items={staleItems} />
        </div>
      </main>
    </AppShell>
  );
}

function formatDuration(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms / 60_000)}min`;
}

function StatCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-xl border border-foreground/10 bg-card px-3 py-3 shadow-panel">
      <p className="text-3xs uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{value}</p>
      <p className="mt-0.5 text-3xs text-muted-foreground/70">{hint}</p>
    </div>
  );
}

function TaskCard({ task }: { task: TaskView }) {
  const badgeClass =
    task.status === "running"
      ? "border-brand/40 bg-brand/10 text-brand"
      : task.status === "awaiting_review"
        ? "border-foreground/20 bg-muted/40 text-foreground"
        : task.status === "failed"
          ? "border-destructive/30 bg-destructive/[0.04] text-destructive"
          : "border-foreground/12 bg-card text-muted-foreground";

  return (
    <li className="rounded-xl border border-foreground/10 bg-card px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-foreground">{task.kindLabel}</span>
        <span className={`shrink-0 rounded border px-1.5 py-0.5 text-3xs ${badgeClass}`}>
          {STATUS_LABELS[task.status] ?? task.status}
        </span>
      </div>
      <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
        {task.goal}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-3xs text-muted-foreground/80">
        <span>{task.createdLabel}</span>
        {task.status === "running" || task.status === "awaiting_review" || task.status === "done" ? (
          <span className="tabular-nums">
            步骤 {task.steps}/{task.stepLimit}
            {task.tokens > 0 ? ` · ${task.tokens.toLocaleString()} tok` : ""}
          </span>
        ) : null}
        {task.pendingProposals > 0 ? (
          <Link href={`/tasks/${task.id}#review`} className="text-brand hover:underline">
            {task.pendingProposals} 条提案待签收
          </Link>
        ) : null}
        <Link href={`/tasks/${task.id}`} className="text-muted-foreground hover:underline">
          详情
        </Link>
        {task.status === "queued" ? <TaskCancelButton taskId={task.id} /> : null}
      </div>
      {task.status === "failed" && task.error ? (
        <p className="mt-1 line-clamp-2 text-3xs text-destructive">{task.error}</p>
      ) : null}
      {task.status === "done" && task.summary ? (
        <p className="mt-1 line-clamp-2 text-3xs text-muted-foreground">{task.summary}</p>
      ) : null}
    </li>
  );
}
