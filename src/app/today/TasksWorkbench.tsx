import Link from "next/link";

import { ProposalReview, type PendingProposalView } from "@/components/tasks/ProposalReview";
import { StaleProposalList, type StaleProposalItem } from "@/components/tasks/StaleProposalList";
import { TaskAutoRefresh } from "@/components/tasks/TaskAutoRefresh";
import { TaskCancelButton } from "@/components/tasks/TaskCancelButton";
import { TaskComposer } from "@/components/tasks/TaskComposer";
import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { folderPath } from "@/lib/documents/folders";
import { formatRelativeTime } from "@/lib/format";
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
import { summarizeSourceStats } from "@/lib/agent/metrics";
import { loadWorkOverview, summarizeInboxDoc } from "@/lib/agent/work-overview";
import { toPendingProposalView } from "@/lib/agent/views";

/**
 * 工作台「全部任务」视图（B5：由原 /tasks 抽出）。
 *
 * 这一屏回答三个问题：
 *   1. **Agent 整理出什么了**——待签收提案（按类型分组，new_doc 逐条预览）；
 *   2. **任务跑到哪了**——进行中的任务与步骤进度（output.stats vs 预算）；
 *   3. **我的库现在什么状态**——收件箱存量、质量与来源度量。
 *
 * 建议条只在「今天」展示（B5）：全量视图是盘点与签收，不再重复推荐动作。
 */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;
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

export async function TasksWorkbench({ ownerId }: { ownerId: string }) {
  const [overview, tasks, folderRows, reviewedWeek, reviewedMonth, editedAccepted] =
    await Promise.all([
      // 待处理统一读模型（B2）：提案 / 草稿 / 失效 / 任务与信号一次查齐。
      loadWorkOverview(ownerId),
      prisma.agentTask.findMany({
        where: { ownerId },
        orderBy: { createdAt: "desc" },
        take: 30,
      }),
      prisma.folder.findMany({
        where: { ownerId },
        select: { id: true, name: true, parentId: true, order: true },
      }),
      prisma.agentProposal.groupBy({
        by: ["status"],
        where: { ownerId, reviewedAt: { gte: new Date(Date.now() - WEEK_MS) } },
        _count: { _all: true },
      }),
      // 质量指标（B2）：近 30 天签收结构。
      prisma.agentProposal.groupBy({
        by: ["status"],
        where: { ownerId, reviewedAt: { gte: new Date(Date.now() - MONTH_MS) } },
        _count: { _all: true },
      }),
      prisma.agentProposal.count({
        where: {
          ownerId,
          status: "accepted",
          editedAtReview: true,
          reviewedAt: { gte: new Date(Date.now() - MONTH_MS) },
        },
      }),
    ]);

  const pendingRows = overview.pendingProposals;
  const staleRows = overview.staleProposals;
  const signals = overview.signals;

  // 来源度量（B4）：近 30 天各入口派了多少、签收率如何。
  const sourceSince = new Date(Date.now() - MONTH_MS);
  const [sourceTasks, sourceProposalRows] = await Promise.all([
    prisma.agentTask.findMany({
      where: { ownerId, createdAt: { gte: sourceSince } },
      select: { source: true },
      take: 1000,
    }),
    prisma.agentProposal.findMany({
      where: { ownerId, createdAt: { gte: sourceSince } },
      select: { status: true, task: { select: { source: true } } },
      take: 2000,
    }),
  ]);
  const sourceStats = summarizeSourceStats(
    sourceTasks,
    sourceProposalRows.map((row) => ({
      source: row.task?.source ?? "unknown",
      status: row.status,
    })),
  );

  // 目标文档标题：只查**当前仍可见**的（提案生成后被撤权的，标题也不该再露出来）。
  const vis = await loadVisibility(ownerId);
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

  // 提案行的任务语境（任务可能已不在最近 30 条里，单独查一次）。
  const proposalTaskIds = [...new Set(pendingRows.map((row) => row.taskId))];
  const proposalTasks = proposalTaskIds.length
    ? await prisma.agentTask.findMany({
        where: { id: { in: proposalTaskIds }, ownerId },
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

  // 每个任务名下还有多少待签收：由统一读模型的提案行直接聚合。
  const pendingCountByTask = new Map<string, number>();
  for (const row of pendingRows) {
    pendingCountByTask.set(row.taskId, (pendingCountByTask.get(row.taskId) ?? 0) + 1);
  }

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

  // AI 整理草稿（对话 / wiki_upsert 的直接产物）：与提案同屏分组。
  const inboxItems = overview.inboxDocs.map(summarizeInboxDoc);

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

  return (
    <>
      <TaskAutoRefresh active={hasRunning} />

      <main className="mx-auto max-w-6xl px-4 py-8">
        {/* 库的当前状态：三个数回答"值不值得现在跑一轮整理" */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatCard label="待签收提案" value={String(pendingViews.length)} hint="签收后才落库" />
          <StatCard
            label="收件箱草稿"
            value={String(signals.inboxCount)}
            hint={signals.inboxCount > 0 ? "可交给收件箱整理" : "暂无草稿"}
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

        <section className="mt-8">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">
              批量与模板任务
            </h2>
            <span className="text-3xs text-muted-foreground">
              日常也可以直接在对话里说一句，由模型识别并派发
            </span>
          </div>
          <div className="mt-3">
            <TaskComposer inboxCount={signals.inboxCount} />
          </div>
        </section>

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
          <h2 className="text-lg font-semibold tracking-tight text-foreground">待处理</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            AI 产出的两种中间态都收在这里：对话里的轻整理进草稿，后台任务产提案。
            草稿由你确认转正，提案由你签收落库——Agent 永远不直接改定稿。
          </p>

          {/* AI 整理草稿（D2）：先列对话直接产出的草稿，再去签收提案。 */}
          <div className="mt-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold tracking-tight text-foreground">AI 整理草稿</h3>
              <span className="text-3xs text-muted-foreground">
                {overview.counts.inbox} 份待确认
              </span>
            </div>
            {inboxItems.length === 0 ? (
              <p className="mt-3 rounded-xl border border-dashed border-foreground/15 px-3 py-5 text-center text-xs text-muted-foreground">
                没有待确认的草稿。对话里说「整理成主题页」会先生成草稿。
              </p>
            ) : (
              <ul className="mt-3 grid gap-2 md:grid-cols-2">
                {inboxItems.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-xl border border-foreground/10 bg-card px-3 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Link
                        href={item.href}
                        className="truncate text-xs font-medium text-foreground hover:underline"
                      >
                        {item.title}
                      </Link>
                      <span className="shrink-0 rounded border border-foreground/12 px-1.5 py-0.5 text-3xs text-muted-foreground">
                        {item.kindLabel}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
                      {item.detail}
                    </p>
                    <div className="mt-1 flex items-center gap-2 text-3xs text-muted-foreground/70">
                      <span>{item.timeLabel}</span>
                      <Link href={item.href} className="text-brand hover:underline">
                        去文档确认
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mt-8">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold tracking-tight text-foreground">待签收提案</h3>
              <span className="text-3xs text-muted-foreground">
                {overview.counts.pendingProposals} 条
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              后台任务的变更建议。new_doc / edit_doc 可以先改标题与正文再签收。
            </p>
            <div className="mt-4">
              <ProposalReview proposals={pendingViews} />
            </div>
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

          {/* 来源度量（B4）：哪个入口派的任务最容易被签收。 */}
          <div className="mt-5 overflow-x-auto rounded-xl border border-foreground/10">
            <table className="w-full min-w-[520px] text-left text-xs">
              <thead className="bg-secondary/40 text-3xs uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">来源</th>
                  <th className="px-3 py-2 font-medium">派发任务</th>
                  <th className="px-3 py-2 font-medium">提案</th>
                  <th className="px-3 py-2 font-medium">待签收</th>
                  <th className="px-3 py-2 font-medium">签收率</th>
                </tr>
              </thead>
              <tbody>
                {sourceStats.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">
                      近 30 天还没有任务。可以从对话、今天页或文档页派发。
                    </td>
                  </tr>
                ) : (
                  sourceStats.map((row) => (
                    <tr key={row.source} className="border-t border-foreground/8">
                      <td className="px-3 py-2 text-foreground">{row.label}</td>
                      <td className="px-3 py-2 tabular-nums text-muted-foreground">{row.tasks}</td>
                      <td className="px-3 py-2 tabular-nums text-muted-foreground">
                        {row.proposals}
                      </td>
                      <td className="px-3 py-2 tabular-nums text-muted-foreground">
                        {row.pending}
                      </td>
                      <td className="px-3 py-2 tabular-nums text-muted-foreground">
                        {row.acceptedRate === null ? "—" : `${row.acceptedRate}%`}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-3xs text-muted-foreground/70">
            签收率 = 已签收 /（已签收 + 已拒绝），不含待签收；样本少时仅供参考。
          </p>
        </section>

        <div className="mt-10">
          <StaleProposalList items={staleItems} />
        </div>
      </main>
    </>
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
