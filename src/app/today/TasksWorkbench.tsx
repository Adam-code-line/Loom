import Link from "next/link";

import { ProposalReview, type PendingProposalView } from "@/components/tasks/ProposalReview";
import { StaleProposalList, type StaleProposalItem } from "@/components/tasks/StaleProposalList";
import { TaskAutoRefresh } from "@/components/tasks/TaskAutoRefresh";
import { TaskCancelButton } from "@/components/tasks/TaskCancelButton";
import { TaskComposer } from "@/components/tasks/TaskComposer";
import { TaskRerunButton } from "@/components/tasks/TaskRerunButton";
import { prisma } from "@/lib/db";
import { loadVisibility, loadVisibleDocSnippets } from "@/lib/documents/access";
import { folderPath } from "@/lib/documents/folders";
import { INBOX_SOURCE_KINDS, INBOX_SOURCE_LABELS } from "@/lib/documents/taxonomy";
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
  type WikiStructurePayload,
  type NewDocPayload,
} from "@/lib/agent/proposals";
import { acceptanceRate, expiredRate, summarizeSourceStats } from "@/lib/agent/metrics";
import { loadTaskBoard, loadWorkOverview, summarizeInboxDoc } from "@/lib/agent/work-overview";
import {
  isActiveTaskStatus,
  isInFlightTaskStatus,
  taskStatusMeta,
} from "@/lib/agent/task-status";
import { describeTaskResult, taskHasNoOutput } from "@/lib/agent/results";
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

/** 列表左侧状态点：一眼分辨"要你动手 / 在跑 / 已收尾"，比文字徽标更安静。 */
const STATUS_DOT: Record<string, string> = {
  running: "bg-brand",
  queued: "bg-muted-foreground/40",
  awaiting_review: "bg-warning",
  failed: "bg-destructive",
  done: "bg-success",
  canceled: "bg-muted-foreground/30",
  expired: "bg-muted-foreground/30",
};

interface TaskView {
  id: string;
  kind: TaskKind;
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
  /** 已签收提案落库的文档（体检报告 / 主题页 / 简报），用于"查看产出"。 */
  deliverableDocId: string | null;
}

export async function TasksWorkbench({ ownerId }: { ownerId: string }) {
  const [overview, board, folderRows, reviewedWeek, reviewedMonth, editedAccepted] =
    await Promise.all([
      // 待处理统一读模型（B2）：提案 / 草稿 / 失效 / 任务与信号一次查齐。
      loadWorkOverview(ownerId),
      // 任务台读模型：活跃任务独立查询，不再从「最近 30 条」里推导。
      loadTaskBoard(ownerId),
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

  // 任务产出：已签收的 new_doc / edit_doc 指向真正落库的文档，用于"查看报告/主题页"。
  const tasks = [...board.active, ...board.recent];
  const taskIds = tasks.map((task) => task.id);
  const deliverableRows = taskIds.length
    ? await prisma.agentProposal.findMany({
        where: {
          ownerId,
          taskId: { in: taskIds },
          status: "accepted",
          kind: { in: ["new_doc", "edit_doc"] },
        },
        orderBy: { reviewedAt: "desc" },
        select: { taskId: true, kind: true, appliedDocId: true, targetDocId: true },
      })
    : [];
  const deliverableByTask = new Map<string, string>();
  for (const row of deliverableRows) {
    const docId = row.appliedDocId ?? row.targetDocId;
    if (!docId) continue;
    // new_doc 最能代表"这次任务的产出"；edit_doc 只在没有报告时兜底。
    if (!deliverableByTask.has(row.taskId) || row.kind === "new_doc") {
      deliverableByTask.set(row.taskId, docId);
    }
  }

  const pendingRows = overview.pendingProposals;
  const staleRows = overview.staleProposals;
  const signals = overview.signals;

  // 来源度量（B4）：近 30 天各入口派了多少、签收率如何。
  // 不加 `take`：这些行数直接进指标，截断会让签收率静默偏小（AGENTS §7.2-17）。
  // 30 天窗口天然限流；行数再涨就改成 groupBy 聚合（保留同一口径）。
  const sourceSince = new Date(Date.now() - MONTH_MS);
  const [sourceTasks, sourceProposalRows] = await Promise.all([
    prisma.agentTask.findMany({
      where: { ownerId, createdAt: { gte: sourceSince } },
      select: { source: true },
    }),
    prisma.agentProposal.findMany({
      where: { ownerId, createdAt: { gte: sourceSince } },
      select: { status: true, task: { select: { source: true } } },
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
  // 索引结构调整提案引用的是索引 / 主题文档 id：审阅时要能看懂"谁移到哪"。
  const structureDocIds = pendingRows
    .filter((row) => row.kind === "wiki_structure")
    .flatMap((row) => {
      const payload = parseProposalPayload(row.kind, row.payload) as WikiStructurePayload | null;
      if (!payload) return [];
      return [
        ...payload.moves.flatMap((move) => [
          move.documentId,
          ...(move.parentId ? [move.parentId] : []),
        ]),
        ...payload.creates.flatMap((create) => (create.parentId ? [create.parentId] : [])),
      ];
    });
  const docLookupIds = [...new Set([...targetIds, ...mergeSourceIds, ...structureDocIds])];
  const docById = await loadVisibleDocSnippets(vis, docLookupIds);
  const docTitleById = new Map([...docById].map(([id, doc]) => [id, doc.title]));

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
      kind: task.kind as TaskKind,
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
      deliverableDocId: deliverableByTask.get(task.id) ?? null,
    };
  });

  const activeTasks = taskViews.filter((task) => isActiveTaskStatus(task.status));
  const archivedTasks = taskViews.filter((task) => !isActiveTaskStatus(task.status));
  // 活跃区再分两档：需要你动手的（待签收 / 失败）排最前，纯在跑的其次。
  const actionTasks = taskViews.filter((task) => {
    const group = taskStatusMeta(task.status).group;
    return group === "review" || group === "recoverable";
  });
  const progressTasks = taskViews.filter((task) => isInFlightTaskStatus(task.status));
  const hasRunning = taskViews.some((task) => isInFlightTaskStatus(task.status));

  const weekCounts = reviewedWeek.map((row) => ({ status: row.status, count: row._count._all }));
  const weekRate = acceptanceRate(weekCounts);

  // 固定四项让空态与有数据共用同一骨架；数量使用全量计数，不受列表上限影响。
  const metrics = [
    { label: "待签收", value: String(overview.counts.pendingProposals) },
    { label: "收件箱草稿", value: String(signals.inboxCount) },
    { label: "进行中", value: String(board.inFlightCount) },
    { label: "本周签收率", value: weekRate !== null ? `${weekRate}%` : "—" },
  ];

  // ── 失效提案（B2）：给"重跑 / 清理"两个出口 ──
  const staleItems: StaleProposalItem[] = staleRows.map((row) => {
    const payload = parseProposalPayload(row.kind, row.payload);
    let title = row.targetDocId ? (docTitleById.get(row.targetDocId) ?? "") : "";
    if (payload && row.kind === "new_doc") title = (payload as NewDocPayload).title;
    if (payload && row.kind === "wiki_structure") {
      title = (payload as WikiStructurePayload).summary;
    }
    return {
      id: row.id,
      kindLabel: PROPOSAL_KIND_LABELS[row.kind as ProposalKind] ?? row.kind,
      title: title || "（无标题）",
      timeLabel: formatRelativeTime(row.createdAt.getTime()),
    };
  });

  // 整理草稿按来源分组（M10）：动作语义不同——对话产物去确认、剪藏去读、
  // 主题草稿去转正。分组计数用全量口径（counts.inboxByKind），不是列表长度。
  const inboxItems = overview.inboxDocs.map(summarizeInboxDoc);
  const inboxGroups = INBOX_SOURCE_KINDS.map((kind) => ({
    kind,
    label: INBOX_SOURCE_LABELS[kind],
    count: overview.counts.inboxByKind[kind],
    items: inboxItems.filter((item) => item.sourceKind === kind),
  })).filter((group) => group.items.length > 0);

  // ── 质量指标（B2）：近 30 天接受率 / 失效率 / 接受时被编辑比例 ──
  const monthCounts = reviewedMonth.map((row) => ({ status: row.status, count: row._count._all }));
  const monthAccepted = monthCounts.find((row) => row.status === "accepted")?.count ?? 0;
  const monthRejected = monthCounts.find((row) => row.status === "rejected")?.count ?? 0;
  const monthDecided = monthAccepted + monthRejected;
  const monthStale = monthCounts.find((row) => row.status === "stale")?.count ?? 0;
  const monthRate = acceptanceRate(monthCounts);
  const staleRate = expiredRate(monthCounts);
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

      <main className="mx-auto w-full max-w-6xl px-4 pb-8 pt-4">
        {/* 固定两乘二 / 四列指标骨架：数字更新不再增删整行。 */}
        <div className="grid grid-cols-2 items-center gap-x-6 gap-y-3 border-b border-foreground/[0.08] pb-4 sm:grid-cols-4">
          {metrics.map((metric) => (
            <span key={metric.label} className="inline-flex items-baseline gap-1.5">
              <span className="min-w-5 text-lg font-semibold tabular-nums text-foreground">
                {metric.value}
              </span>
              <span className="text-xs text-muted-foreground">{metric.label}</span>
            </span>
          ))}
        </div>

        <section className="mt-8">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">模板任务</h2>
          <div className="mt-3">
            <TaskComposer inboxCount={signals.inboxCount} />
          </div>
        </section>

        {/* 审阅固定在任务状态之前：签收引发的完成 / 归档不会推动当前操作区。 */}
        <section id="review" className="mt-8 scroll-mt-4" aria-labelledby="work-review">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="work-review" className="text-sm font-semibold tracking-tight text-foreground">
              待处理
            </h2>
            <span className="text-3xs tabular-nums text-muted-foreground">
              {overview.counts.inbox} 份草稿 · {overview.counts.pendingProposals} 条提案
            </span>
          </div>

          {inboxItems.length === 0 && pendingViews.length === 0 ? (
            <p className="mt-3 rounded-xl border border-dashed border-foreground/10 px-3 py-3 text-xs text-muted-foreground">
              没有待处理项。
            </p>
          ) : null}

          {pendingViews.length > 0 ? (
            <div className="mt-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold tracking-tight text-foreground">待签收提案</h3>
                <span className="text-3xs text-muted-foreground">
                  {overview.counts.pendingProposals} 条
                </span>
              </div>
              <div className="mt-4">
                <ProposalReview proposals={pendingViews} />
              </div>
            </div>
          ) : null}

          {/* 草稿位于审阅提案之后，导入新增草稿不会改变现有提案的位置。 */}
          {inboxItems.length > 0 ? (
            <div className="mt-8">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold tracking-tight text-foreground">
                  整理草稿
                </h3>
                <span className="text-3xs tabular-nums text-muted-foreground">
                  {overview.counts.inbox} 份待确认
                  {overview.counts.inbox > inboxItems.length
                    ? ` · 列表显示最近 ${inboxItems.length} 份`
                    : ""}
                </span>
              </div>
              {inboxGroups.map((group) => (
                <div key={group.kind} className="mt-4">
                  <p className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                    {group.label}
                    <span className="ml-1.5 tabular-nums">{group.count}</span>
                  </p>
                  <ul className="mt-2 grid gap-2 md:grid-cols-2">
                    {group.items.map((item) => (
                      <li
                        key={item.id}
                        className="rounded-xl border border-foreground/10 bg-card px-3 py-2.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-200"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Link
                            href={item.href}
                            className="truncate text-xs font-medium text-foreground hover:underline"
                          >
                            {item.title}
                          </Link>
                          <span className="shrink-0 text-3xs tabular-nums text-muted-foreground/70">
                            {item.timeLabel}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
                          {item.detail}
                        </p>
                        <div className="mt-1 text-3xs">
                          <Link href={item.href} className="text-brand hover:underline">
                            打开草稿
                          </Link>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : null}
        </section>

        <section className="mt-10" aria-labelledby="work-tasks">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="work-tasks" className="text-sm font-semibold tracking-tight text-foreground">
              任务
            </h2>
            <span className="text-3xs text-muted-foreground">
              {activeTasks.length} 活跃 · {archivedTasks.length} 历史
            </span>
          </div>
          {taskViews.length === 0 ? (
            <p className="mt-3 rounded-xl border border-dashed border-foreground/10 px-3 py-3 text-xs text-muted-foreground">
              还没有任务记录。用上面的模板或一句话让 Agent 开始整理。
            </p>
          ) : (
            <>
              <TaskGroup title="待你处理" tasks={actionTasks} />
              <TaskGroup title="进行中" tasks={progressTasks} />
              {actionTasks.length === 0 && progressTasks.length === 0 ? (
                <p className="mt-3 text-xs text-muted-foreground">没有进行中的任务。</p>
              ) : null}

              {archivedTasks.length > 0 ? (
                <details className="group mt-5 rounded-xl border border-foreground/10">
                  <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-2xs text-muted-foreground transition [&::-webkit-details-marker]:hidden">
                    历史任务（{archivedTasks.length}）
                    <span className="group-open:hidden">展开</span>
                    <span className="hidden group-open:inline">收起</span>
                  </summary>
                  <ul className="divide-y divide-foreground/[0.06] border-t border-foreground/[0.06]">
                    {archivedTasks.map((task) => (
                      <TaskRow key={task.id} task={task} />
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          )}
        </section>

        {/* 质量与来源是运营视角的盘点数据，默认收起，不占首屏。 */}
        <details className="group mt-10 rounded-xl border border-foreground/10">
          <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold tracking-tight text-foreground transition [&::-webkit-details-marker]:hidden">
            质量与来源（近 30 天）
            <span className="text-2xs font-normal text-muted-foreground group-open:hidden">
              展开
            </span>
            <span className="hidden text-2xs font-normal text-muted-foreground group-open:inline">
              收起
            </span>
          </summary>
          <div className="px-4 pb-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard
              label="30 天接受率"
              value={monthRate === null ? "—" : `${monthRate}%`}
              hint={monthDecided > 0 ? `已决 ${monthDecided} 条` : "近 30 天没有签收记录"}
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
          </div>
        </details>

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

function TaskGroup({ title, tasks }: { title: string; tasks: TaskView[] }) {
  if (tasks.length === 0) return null;
  return (
    <div className="mt-5">
      <h3 className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
        {title}
      </h3>
      <ul className="mt-1.5 divide-y divide-foreground/[0.06] overflow-hidden rounded-xl border border-foreground/10 bg-card">
        {tasks.map((task) => (
          <TaskRow key={task.id} task={task} />
        ))}
      </ul>
    </div>
  );
}

/**
 * 单行任务：状态点 + 类型/状态 + 一句话目标 + 右侧动作。
 * 摘要、步骤、token 不再进列表——需要时点进详情看，列表只回答"这条要不要我管"。
 */
function TaskRow({ task }: { task: TaskView }) {
  const isFailed = task.status === "failed";
  // 完成/待签收的任务显示"产出了什么"，而不是继续复述当初的目标。
  const result = describeTaskResult({
    kind: task.kind,
    status: task.status,
    taskId: task.id,
    pendingProposals: task.pendingProposals,
    deliverableDocId: task.deliverableDocId,
  });
  // 完成但无产出（M14）：不按成功展示，给中性状态点与重跑入口。
  const noOutput = taskHasNoOutput({
    status: task.status,
    pendingProposals: task.pendingProposals,
    deliverableDocId: task.deliverableDocId,
  });
  const detail = isFailed && task.error ? task.error : (result?.text ?? task.goal);
  return (
    <li className="flex items-center gap-3 px-3 py-2.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-200">
      <span
        className={`size-1.5 shrink-0 rounded-full ${
          noOutput ? "bg-muted-foreground/40" : (STATUS_DOT[task.status] ?? "bg-muted-foreground/40")
        }`}
        aria-hidden
      />
      <Link href={`/tasks/${task.id}`} className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-xs font-medium text-foreground">{task.kindLabel}</span>
          <span className="shrink-0 text-3xs text-muted-foreground">
            {taskStatusMeta(task.status).label}
          </span>
        </span>
        <span
          className={`mt-0.5 block truncate text-2xs ${
            isFailed ? "text-destructive" : "text-muted-foreground"
          }`}
          title={detail}
        >
          {detail}
        </span>
      </Link>
      <div className="flex shrink-0 items-center gap-2 text-3xs text-muted-foreground">
        {result ? (
          <Link href={result.href} className="text-brand hover:underline">
            {result.cta}
          </Link>
        ) : null}
        <span className="hidden tabular-nums sm:inline">{task.createdLabel}</span>
        {task.status === "queued" ? <TaskCancelButton taskId={task.id} /> : null}
        {task.status === "failed" || task.status === "expired" ? (
          <TaskRerunButton
            taskId={task.id}
            label={task.status === "expired" ? "重新生成" : "重试"}
          />
        ) : null}
        {noOutput ? <TaskRerunButton taskId={task.id} label="重新运行" /> : null}
      </div>
    </li>
  );
}
