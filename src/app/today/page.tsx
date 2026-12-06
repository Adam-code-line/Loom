import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, CalendarClock, CheckCircle2, Inbox, Loader2 } from "lucide-react";

import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { DedupBriefButton } from "@/components/tasks/DedupBriefButton";
import { QuickDispatch } from "@/components/tasks/QuickDispatch";
import { SuggestionBar, type TaskSuggestion } from "@/components/tasks/SuggestionBar";
import { TaskAutoRefresh } from "@/components/tasks/TaskAutoRefresh";
import { WorkbenchTabs } from "@/components/workbench/WorkbenchTabs";
import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import { sessionUser } from "@/lib/session";
import { parseProposalPayload, type NewDocPayload } from "@/lib/agent/proposals";
import { BRIEF_TITLE_PREFIX, isBriefPayload } from "@/lib/agent/brief";
import { pickDuplicateBriefProposalIds, reconcileStuckTasks } from "@/lib/agent/cleanup";
import { deriveSignals, lintAgeDays } from "@/lib/agent/signals";
import { loadWorkOverview, summarizeProposal } from "@/lib/agent/work-overview";

import { TasksWorkbench } from "./TasksWorkbench";

/**
 * 工作台 /today（B5：今天与任务台合并）。
 *
 * 一个入口、两个标签：
 *   - `今天`：第一屏回答"今天有什么"——在飞的今日上下文、最近简报、
 *     待签收提案与现在值得做的动作；
 *   - `?view=all`：全量任务、模板、待处理、质量与来源度量（原 /tasks）。
 *
 * 生成反馈：在飞任务服务端渲染成「正在生成」卡片，并有 5s 自动刷新；
 * 客户端按钮成功后保持 busy，不再出现"点了没反应 → 重复点击 → 重复简报"。
 */
export const dynamic = "force-dynamic";

const LINT_SUGGEST_DAYS = 7;
const BRIEF_PENDING_LIMIT = 5;

interface PendingItem {
  id: string;
  kindLabel: string;
  title: string;
  detail: string;
  timeLabel: string;
}

const DEDUPE_ACTIVE_STATUSES = ["queued", "running"] as const;

export default async function TodayPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  const user = await sessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/today")}`);

  const params = await searchParams;
  const view = params?.view === "all" ? "all" : "today";

  // 查看即收敛：worker 没在跑时，也能把"提案已处理完 / 超期"的待签收任务收口。
  // 幂等且只在真有卡住任务时写库，成本是一条按 (ownerId,status) 索引的查询。
  await reconcileStuckTasks(Date.now(), { ownerId: user.id });

  if (view === "all") {
    return (
      <AppShell>
        <AppHeader title="工作台" />
        <div className="mx-auto w-full max-w-6xl px-4 pt-5">
          <WorkbenchTabs active="all" />
        </div>
        <TasksWorkbench ownerId={user.id} />
      </AppShell>
    );
  }

  const now = Date.now();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);

  // 待处理统一读模型（B2）：提案 / 草稿 / 失效 / 任务与信号一次查齐。
  // B5 追加在飞的简报任务：页面据此渲染「正在生成」并开启自动刷新。
  const [overview, briefDoc, activeBriefTasks] = await Promise.all([
    loadWorkOverview(user.id),
    prisma.document.findFirst({
      where: {
        ownerId: user.id,
        // 显式类型优先；历史数据可能被语义层改写过 docKind，用标题前缀兜底。
        OR: [{ docKind: "brief" }, { title: { startsWith: BRIEF_TITLE_PREFIX } }],
      },
      orderBy: { updatedAt: "desc" },
      select: { id: true, title: true, summary: true, content: true, updatedAt: true },
    }),
    prisma.agentTask.findMany({
      where: {
        ownerId: user.id,
        kind: "daily_brief",
        status: { in: [...DEDUPE_ACTIVE_STATUSES] },
      },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, status: true, createdAt: true },
    }),
  ]);
  const pendingRows = overview.pendingProposals;
  const signals = overview.signals;
  const activeBrief = activeBriefTasks[0] ?? null;

  // ── 今日简报：优先最近一份待签收的简报提案，否则最近一份正式简报文档 ──
  const briefProposalRows = pendingRows.flatMap((row) => {
    if (row.kind !== "new_doc") return [];
    const payload = parseProposalPayload(row.kind, row.payload) as NewDocPayload | null;
    if (!payload) return [];
    if (!isBriefPayload(payload)) return [];
    return [{ row, payload }];
  });
  // pendingRows 按 createdAt 升序，取最后一条即最新一份。
  const latestBrief = briefProposalRows.at(-1) ?? null;

  let brief: {
    title: string;
    preview: string;
    timeLabel: string;
    pending: boolean;
    docId?: string;
    proposalId?: string;
  } | null = null;

  if (latestBrief) {
    brief = {
      title: latestBrief.payload.title,
      preview: markdownToPlainText(latestBrief.payload.content, 320),
      timeLabel: formatRelativeTime(latestBrief.row.createdAt.getTime()),
      pending: true,
      proposalId: latestBrief.row.id,
    };
  } else if (briefDoc) {
    brief = {
      title: briefDoc.title,
      preview: markdownToPlainText(briefDoc.summary || briefDoc.content, 320),
      timeLabel: formatRelativeTime(briefDoc.updatedAt.getTime()),
      pending: false,
      docId: briefDoc.id,
    };
  }

  const briefIsToday = latestBrief
    ? latestBrief.row.createdAt.getTime() >= todayStart.getTime()
    : Boolean(briefDoc && briefDoc.updatedAt.getTime() >= todayStart.getTime());

  // 历史重复（B5）：在飞任务 >1，或同一天有多份待签收简报。
  const duplicateProposalIds = pickDuplicateBriefProposalIds(
    briefProposalRows.map(({ row }) => ({
      id: row.id,
      payload: row.payload,
      createdAt: row.createdAt,
    })),
  );
  const duplicateBriefCount =
    Math.max(0, activeBriefTasks.length - 1) + duplicateProposalIds.length;

  // ── 待签收（除简报外的最近几条）──
  const otherRows = pendingRows.filter((row) => row.id !== brief?.proposalId).slice(0, BRIEF_PENDING_LIMIT);
  const targetIds = [
    ...new Set(otherRows.map((row) => row.targetDocId).filter((id): id is string => Boolean(id))),
  ];
  const vis = await loadVisibility(user.id);
  const targetDocs = targetIds.length
    ? await prisma.document.findMany({
        where: { AND: [{ id: { in: targetIds } }, docVisibleWhere(vis)] },
        select: { id: true, title: true },
      })
    : [];
  const titleById = new Map(targetDocs.map((doc) => [doc.id, doc.title]));

  const pendingItems: PendingItem[] = otherRows.map((row) =>
    summarizeProposal(row, (id) => titleById.get(id)),
  );

  // ── 建议动作（B4：统一由 signals.ts 派生；简报生成只在第一屏给入口，
  //    不再重复出现在建议条里）──
  const suggestions: TaskSuggestion[] = [];
  for (const signal of deriveSignals(signals)) {
    suggestions.push({
      kind: signal.action,
      href: signal.href,
      label: signal.label,
      hint: signal.hint,
    });
  }
  const lintAge = lintAgeDays(signals, now);
  if (lintAge === null || lintAge > LINT_SUGGEST_DAYS) {
    suggestions.push({
      kind: "lint_audit",
      label: lintAge === null ? "还没有跑过体检" : `距上次体检已 ${lintAge} 天`,
      hint: "六类规则全库扫描，产出体检报告与修复提案",
    });
  }

  return (
    <AppShell>
      <AppHeader
        title="工作台"
        titleExtra={
          <span className="shrink-0 text-xs text-muted-foreground">
            {signals.pendingProposals > 0
              ? `${signals.pendingProposals} 条待签收`
              : "全部已处理"}
          </span>
        }
      />
      <TaskAutoRefresh active={Boolean(activeBrief)} />

      <div className="mx-auto w-full max-w-6xl px-4 pt-5">
        <WorkbenchTabs active="today" />
      </div>

      <main className="mx-auto max-w-5xl px-4 pb-8 pt-4">
        {/* 第一屏：今日上下文（在飞 → 简报 → 空状态） */}
        <section className="rounded-2xl border border-brand/25 bg-brand/[0.04] px-5 py-5 shadow-panel">
          <div className="flex items-center justify-between gap-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-brand">
              <CalendarClock className="size-3.5" />
              今日上下文
            </p>
            {activeBrief ? (
              <span className="rounded-full border border-brand/30 bg-card px-2 py-0.5 text-3xs text-brand">
                {activeBrief.status === "queued" ? "排队中" : "生成中"}
              </span>
            ) : brief ? (
              <span className="rounded-full border border-foreground/12 bg-card px-2 py-0.5 text-3xs text-muted-foreground">
                {brief.pending ? "待签收" : "已定稿"} · {brief.timeLabel}
              </span>
            ) : null}
          </div>

          {activeBrief ? (
            <div className="mt-3">
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                <Loader2 className="size-4 animate-spin text-brand" />
                正在生成今日上下文…
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                Agent 正在汇总近两天的变更与待办，完成后以「待签收」出现在这里。
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-2xs">
                <Link
                  href={`/tasks/${activeBrief.id}`}
                  className="text-brand transition hover:underline"
                >
                  查看任务进度 →
                </Link>
                <span className="text-3xs text-muted-foreground/70">
                  开始于 {formatRelativeTime(activeBrief.createdAt.getTime())}
                </span>
              </div>
            </div>
          ) : brief ? (
            <>
              <h1 className="mt-2 text-lg font-semibold tracking-tight text-foreground">
                {brief.title}
              </h1>
              <p className="mt-2 line-clamp-5 whitespace-pre-wrap text-sm leading-relaxed text-muted-foreground">
                {brief.preview || "（暂无内容预览）"}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {brief.pending ? (
                  <Link
                    href="/today?view=all#review"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90"
                  >
                    <CheckCircle2 className="size-3.5" />
                    去签收
                  </Link>
                ) : brief.docId ? (
                  <Link
                    href={`/docs/${brief.docId}`}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90"
                  >
                    阅读全文 <ArrowRight className="size-3.5" />
                  </Link>
                ) : null}
                {briefIsToday ? null : (
                  <QuickDispatch
                    kind="daily_brief"
                    busyLabel="正在生成今日上下文…"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 bg-card px-3 py-1.5 text-2xs font-medium text-foreground transition hover:border-brand/40 disabled:opacity-60"
                  >
                    刷新今日上下文
                  </QuickDispatch>
                )}
              </div>
            </>
          ) : (
            <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted-foreground">
                还没有生成今天的内容。让 Agent 扫一遍近两天的变更与待办，写一份《今日上下文》。
              </p>
              <QuickDispatch
                kind="daily_brief"
                busyLabel="正在生成今日上下文…"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90 disabled:opacity-50"
              >
                生成今日上下文
              </QuickDispatch>
            </div>
          )}
        </section>

        {duplicateBriefCount > 0 ? <DedupBriefButton count={duplicateBriefCount} /> : null}

        {suggestions.length > 0 ? (
          <div className="mt-4">
            <SuggestionBar suggestions={suggestions} source="today" />
          </div>
        ) : null}

        <div className="mt-8">
          {/* 待处理（B3）：提案优先，草稿只给一条汇总入口——今天页只回答
              "现在要处理什么"，全量任务/质量/草稿列表在「全部任务」。 */}
          <section>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold tracking-tight text-foreground">待处理</h2>
              <Link
                href="/today?view=all#review"
                className="text-2xs text-muted-foreground transition hover:text-foreground"
              >
                全部待处理与任务 →
              </Link>
            </div>
            {overview.counts.inbox > 0 ? (
              <Link
                href="/today?view=all#review"
                className="mt-3 flex items-center gap-2 rounded-xl border border-foreground/10 bg-secondary/40 px-3 py-2 text-2xs text-muted-foreground transition hover:border-brand/40 hover:text-foreground"
              >
                <Inbox className="size-3.5 shrink-0 text-brand" aria-hidden />
                另有 {overview.counts.inbox} 份 AI 整理草稿待确认
                <ArrowRight className="ml-auto size-3" aria-hidden />
              </Link>
            ) : null}
            {pendingItems.length === 0 ? (
              <p className="mt-3 text-xs text-muted-foreground">
                没有待签收的提案。Agent 的整理结果会先落到这里。
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {pendingItems.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-xl border border-foreground/10 bg-card px-3 py-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-foreground">
                        {item.title}
                      </span>
                      <span className="shrink-0 rounded border border-foreground/12 px-1.5 py-0.5 text-3xs text-muted-foreground">
                        {item.kindLabel}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
                      {item.detail || "（无说明）"}
                    </p>
                    <p className="mt-1 text-3xs text-muted-foreground/70">{item.timeLabel}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </main>
    </AppShell>
  );
}
