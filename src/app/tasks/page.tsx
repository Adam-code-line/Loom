import { redirect } from "next/navigation";

import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { ProposalReview, type PendingProposalView } from "@/components/tasks/ProposalReview";
import { SuggestionBar, type TaskSuggestion } from "@/components/tasks/SuggestionBar";
import { TaskAutoRefresh } from "@/components/tasks/TaskAutoRefresh";
import { TaskCancelButton } from "@/components/tasks/TaskCancelButton";
import { TaskComposer } from "@/components/tasks/TaskComposer";
import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { diffLines, diffStats } from "@/lib/documents/diff";
import { folderPath } from "@/lib/documents/folders";
import { sessionUser } from "@/lib/session";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import { uncoveredClusters } from "@/lib/agent/clusters";
import {
  KIND_LABELS,
  LOW_RISK_PROPOSAL_KINDS,
  parseBudget,
  parseJsonObject,
  type TaskKind,
  type TaskStats,
} from "@/lib/agent/types";
import {
  parseProposalPayload,
  type EditPayload,
  type LinkSuggestionsPayload,
  type MovePayload,
  type NewDocPayload,
  type TagsPayload,
} from "@/lib/agent/proposals";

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
const INBOX_SUGGEST_MIN = 5;
const SHELL_TOPIC_SUGGEST_MIN = 3;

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
        select: { sourceDocIds: true, tags: true },
        take: 500,
      }),
      // 建议条信号④（供给侧，A4 补）：可编译主题簇的素材——非草稿全量取候选，
      // 聚簇在 JS 里做（clusterByTags 上限 8 簇 / 每簇 10 篇，500 篇足够覆盖）。
      prisma.document.findMany({
        where: { ownerId: user.id, inbox: false },
        select: { id: true, title: true, tags: true, aiTags: true, updatedAt: true },
        take: 500,
      }),
    ]);

  // 目标文档标题：只查**当前仍可见**的（提案生成后被撤权的，标题也不该再露出来）。
  // content 给 edit 提案算 diff（典型待签收是几十条，正文只在需要时拼片段）。
  const vis = await loadVisibility(user.id);
  const targetIds = [
    ...new Set(pendingRows.map((row) => row.targetDocId).filter((id): id is string => Boolean(id))),
  ];
  const targetDocs = targetIds.length
    ? await prisma.document.findMany({
        where: { AND: [{ id: { in: targetIds } }, docVisibleWhere(vis)] },
        select: { id: true, title: true, content: true },
      })
    : [];
  const docById = new Map(targetDocs.map((doc) => [doc.id, doc]));
  const docTitleById = new Map(targetDocs.map((doc) => [doc.id, doc.title]));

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

  const pendingViews: PendingProposalView[] = pendingRows.map((row) => {
    const task = taskById.get(row.taskId);
    const taskKind = (task?.kind ?? "custom") as TaskKind;
    const base: PendingProposalView = {
      id: row.id,
      kind: row.kind,
      rationale: row.rationale,
      timeLabel: formatRelativeTime(row.createdAt.getTime()),
      taskLabel: KIND_LABELS[taskKind] ?? taskKind,
      taskGoal: task?.goal ? markdownToPlainText(task.goal, 48) : "",
      lowRisk: (LOW_RISK_PROPOSAL_KINDS as readonly string[]).includes(row.kind),
      docTitle: row.targetDocId ? (docTitleById.get(row.targetDocId) ?? null) : null,
    };
    const payload = parseProposalPayload(row.kind, row.payload);
    if (!payload) return { ...base, broken: true };
    if (row.kind === "new_doc") {
      const p = payload as NewDocPayload;
      return {
        ...base,
        newDoc: {
          title: p.title,
          docKind: p.docKind,
          tags: p.tags,
          preview: markdownToPlainText(p.content, 200),
        },
      };
    }
    if (row.kind === "tag_suggestions") {
      const p = payload as TagsPayload;
      return { ...base, tags: { add: p.add, remove: p.remove } };
    }
    if (row.kind === "move") {
      const p = payload as MovePayload;
      return { ...base, move: { folderId: p.folderId, folderPath: folderPathOf(p.folderId) } };
    }
    if (row.kind === "edit_doc") {
      const p = payload as EditPayload;
      const current = row.targetDocId ? docById.get(row.targetDocId) : undefined;
      // diff 用"当前库里的正文 → 提案正文"，窗口截在首个变更附近（最多 60 行）。
      const allLines = current ? diffLines(current.content, p.newContent) : [];
      const stats = diffStats(allLines);
      const firstChange = allLines.findIndex((line) => line.kind !== "same");
      const start = firstChange === -1 ? 0 : Math.max(0, firstChange - 3);
      const end = Math.min(allLines.length, start + 60);
      return {
        ...base,
        edit: {
          title: p.title,
          added: stats.added,
          removed: stats.removed,
          truncated: start > 0 || end < allLines.length,
          lines: allLines.slice(start, end),
        },
      };
    }
    if (row.kind === "link_suggestions") {
      const p = payload as LinkSuggestionsPayload;
      return { ...base, links: p.links };
    }
    return { ...base, broken: true };
  });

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

        <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <section id="review">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">待签收</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              AI 的整理结果先落成提案，你点了接受才写进文档库——Agent 永远不直接改定稿。
            </p>
            <div className="mt-4">
              <ProposalReview proposals={pendingViews} />
            </div>
          </section>

          <aside className="space-y-6">
            <section>
              <h2 className="text-sm font-semibold tracking-tight text-foreground">进行中</h2>
              {activeTasks.length === 0 ? (
                <p className="mt-2 rounded-xl border border-dashed border-foreground/15 px-3 py-4 text-xs text-muted-foreground">
                  没有进行中的任务。
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {activeTasks.map((task) => (
                    <TaskCard key={task.id} task={task} />
                  ))}
                </ul>
              )}
            </section>

            <section>
              <h2 className="text-sm font-semibold tracking-tight text-foreground">最近任务</h2>
              {archivedTasks.length === 0 ? (
                <p className="mt-2 rounded-xl border border-dashed border-foreground/15 px-3 py-4 text-xs text-muted-foreground">
                  还没有任务记录。
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {archivedTasks.map((task) => (
                    <TaskCard key={task.id} task={task} />
                  ))}
                </ul>
              )}
            </section>
          </aside>
        </div>
      </main>
    </AppShell>
  );
}

function StatCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-xl border border-foreground/10 bg-card px-3 py-3 shadow-panel">
      <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">{value}</p>
      <p className="mt-0.5 text-[10px] text-muted-foreground/70">{hint}</p>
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
        <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] ${badgeClass}`}>
          {STATUS_LABELS[task.status] ?? task.status}
        </span>
      </div>
      <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
        {task.goal}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted-foreground/80">
        <span>{task.createdLabel}</span>
        {task.status === "running" || task.status === "awaiting_review" || task.status === "done" ? (
          <span className="tabular-nums">
            步骤 {task.steps}/{task.stepLimit}
            {task.tokens > 0 ? ` · ${task.tokens.toLocaleString()} tok` : ""}
          </span>
        ) : null}
        {task.pendingProposals > 0 ? (
          <a href="#review" className="text-brand hover:underline">
            {task.pendingProposals} 条提案待签收
          </a>
        ) : null}
        {task.status === "queued" ? <TaskCancelButton taskId={task.id} /> : null}
      </div>
      {task.status === "failed" && task.error ? (
        <p className="mt-1 line-clamp-2 text-[10px] text-destructive">{task.error}</p>
      ) : null}
      {task.status === "done" && task.summary ? (
        <p className="mt-1 line-clamp-2 text-[10px] text-muted-foreground">{task.summary}</p>
      ) : null}
    </li>
  );
}
