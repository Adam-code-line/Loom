import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, CalendarClock, Inbox } from "lucide-react";

import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { SuggestionBar, type TaskSuggestion } from "@/components/tasks/SuggestionBar";
import { WorkbenchTabs } from "@/components/workbench/WorkbenchTabs";
import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { sessionUser } from "@/lib/session";
import { reconcileStuckTasks } from "@/lib/agent/cleanup";
import { deriveSignals, lintAgeDays } from "@/lib/agent/signals";
import { loadWorkOverview, summarizeProposal } from "@/lib/agent/work-overview";

import { TasksWorkbench } from "./TasksWorkbench";

/**
 * 工作台 /today（B5：今天与任务台合并）。
 *
 * 一个入口、两个标签：
 *   - `今天`：第一屏回答"现在要处理什么"——待签收提案与值得做的动作；
 *   - `?view=all`：全量任务、模板、待处理、质量与来源度量（原 /tasks）。
 *
 * 今日上下文已迁到 Wiki 首页（docs/04-知识区与Wiki/主题视图与分层知识图谱方案.md §4.3）：
 * 它是"知识库今天的状态"，不是待执行任务；工作台只留一行入口链接。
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

  // 待处理统一读模型（B2）：提案 / 草稿 / 失效 / 任务与信号一次查齐。
  const overview = await loadWorkOverview(user.id);
  const pendingRows = overview.pendingProposals;
  const signals = overview.signals;

  // ── 待签收（最近几条）──
  const otherRows = pendingRows.slice(0, BRIEF_PENDING_LIMIT);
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

  // ── 建议动作（B4：统一由 signals.ts 派生）──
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

      <div className="mx-auto w-full max-w-6xl px-4 pt-5">
        <WorkbenchTabs active="today" />
      </div>

      <main className="mx-auto max-w-5xl px-4 pb-8 pt-4">
        {/* 今日上下文已迁到 Wiki 首页（方案 §4.3）：只留一行入口，
            避免用户以为入口消失；生成/刷新也只在 Wiki 首页提供。 */}
        <Link
          href="/docs/wiki"
          className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-foreground/10 bg-card/60 px-3 py-2 text-2xs text-muted-foreground transition hover:border-brand/40 hover:text-foreground"
        >
          <span className="flex items-center gap-1.5">
            <CalendarClock className="size-3.5 text-brand" />
            今日上下文在 Wiki 首页
          </span>
          <ArrowRight className="size-3" />
        </Link>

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
              <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                {pendingItems.map((item) => (
                  <li
                    key={item.id}
                    className="min-w-0 rounded-xl border border-foreground/10 bg-card px-3 py-2.5"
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
