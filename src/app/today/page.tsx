import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, CalendarClock, CheckCircle2, Inbox, MessageSquare } from "lucide-react";

import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { QuickDispatch } from "@/components/tasks/QuickDispatch";
import { SuggestionBar, type TaskSuggestion } from "@/components/tasks/SuggestionBar";
import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import { sessionUser } from "@/lib/session";
import {
  PROPOSAL_KIND_LABELS,
  type ProposalKind,
} from "@/lib/agent/types";
import {
  parseProposalPayload,
  type EditPayload,
  type LinkSuggestionsPayload,
  type MovePayload,
  type NewDocPayload,
  type TagsPayload,
} from "@/lib/agent/proposals";
import { deriveSignals, lintAgeDays, loadAgentSignals } from "@/lib/agent/signals";

/**
 * 「今天」登录后首页（docs/Agent编排优化建议.md §4.1，B1）。
 *
 * 北极星场景：早上打开电脑，第一屏就该看到"今天有什么"——最近一份简报、
 * 等你签收的提案、以及现在值得做的动作。原来这些只是任务台里的一堆行，
 * 旗舰体验可感知性太弱；这一页把它们提到入口层。
 *
 * 整页 RSC 直读库，无副作用；写操作只发生在点按钮（QuickDispatch / SuggestionBar）。
 */
export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;
const LINT_SUGGEST_DAYS = 7;
const BRIEF_PENDING_LIMIT = 5;

interface PendingItem {
  id: string;
  kindLabel: string;
  title: string;
  detail: string;
  timeLabel: string;
}

export default async function TodayPage() {
  const user = await sessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/today")}`);

  const now = Date.now();
  const [pendingRows, briefDoc, signals] = await Promise.all([
    prisma.agentProposal.findMany({
      where: { ownerId: user.id, status: "pending" },
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    prisma.document.findFirst({
      where: { ownerId: user.id, docKind: "brief" },
      orderBy: { updatedAt: "desc" },
      select: { id: true, title: true, summary: true, content: true, updatedAt: true },
    }),
    loadAgentSignals(user.id),
  ]);

  // ── 今日简报：优先待签收的简报提案（刚跑完还没签），否则最近一份正式简报文档 ──
  let brief: {
    title: string;
    preview: string;
    timeLabel: string;
    pending: boolean;
    docId?: string;
    proposalId?: string;
  } | null = null;

  for (const row of pendingRows) {
    if (row.kind !== "new_doc") continue;
    const payload = parseProposalPayload(row.kind, row.payload) as NewDocPayload | null;
    if (!payload) continue;
    if (payload.docKind === "brief" || payload.title.startsWith("今日上下文")) {
      brief = {
        title: payload.title,
        preview: markdownToPlainText(payload.content, 320),
        timeLabel: formatRelativeTime(row.createdAt.getTime()),
        pending: true,
        proposalId: row.id,
      };
      break;
    }
  }
  if (!brief && briefDoc) {
    brief = {
      title: briefDoc.title,
      preview: markdownToPlainText(briefDoc.summary || briefDoc.content, 320),
      timeLabel: formatRelativeTime(briefDoc.updatedAt.getTime()),
      pending: false,
      docId: briefDoc.id,
    };
  }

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

  const pendingItems: PendingItem[] = otherRows.map((row) => {
    const kindLabel = PROPOSAL_KIND_LABELS[row.kind as ProposalKind] ?? row.kind;
    const docTitle = row.targetDocId ? (titleById.get(row.targetDocId) ?? "（文档不可见）") : "";
    const payload = parseProposalPayload(row.kind, row.payload);
    let title = docTitle || kindLabel;
    let detail = row.rationale;
    if (payload && row.kind === "new_doc") {
      const p = payload as NewDocPayload;
      title = p.title;
      detail = markdownToPlainText(p.content, 80);
    } else if (payload && row.kind === "tag_suggestions") {
      const p = payload as TagsPayload;
      detail = `+${p.add.length} / -${p.remove.length} 个标签 · ${row.rationale}`;
    } else if (payload && row.kind === "move") {
      const p = payload as MovePayload;
      detail = `${p.folderId ? "移动到目录" : "移回根目录"} · ${row.rationale}`;
    } else if (payload && row.kind === "edit_doc") {
      const p = payload as EditPayload;
      title = p.title || docTitle || kindLabel;
    } else if (payload && row.kind === "link_suggestions") {
      const p = payload as LinkSuggestionsPayload;
      detail = `补 ${p.links.length} 个双链 · ${row.rationale}`;
    }
    return {
      id: row.id,
      kindLabel,
      title,
      detail,
      timeLabel: formatRelativeTime(row.createdAt.getTime()),
    };
  });

  // ── 建议动作（B4：收件箱 / 提案积压 / 主题页过期 / 未读评论信号统一由
  //    signals.ts 派生，与任务台同一口径）──
  const suggestions: TaskSuggestion[] = [];
  const briefIsToday =
    brief && !brief.pending
      ? Boolean(briefDoc && now - briefDoc.updatedAt.getTime() < DAY_MS)
      : Boolean(brief?.pending);
  if (!briefIsToday) {
    suggestions.push({
      kind: "daily_brief",
      label: brief ? "刷新今日上下文" : "生成今日上下文",
      hint: "汇总最近两天的变更、待签收提案与草稿，产出一篇《今日上下文》",
    });
  }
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
        logo
        title="今天"
        titleExtra={
          <span className="shrink-0 text-xs text-muted-foreground">
            {signals.pendingProposals > 0
              ? `${signals.pendingProposals} 条待签收`
              : "全部已处理"}
          </span>
        }
        actions={
          <Link
            href="/tasks"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground transition hover:text-foreground"
          >
            任务台 <ArrowRight className="size-3" />
          </Link>
        }
      />

      <main className="mx-auto max-w-5xl px-4 py-8">
        {/* 第一屏：今日上下文 */}
        <section className="rounded-2xl border border-brand/25 bg-brand/[0.04] px-5 py-5 shadow-panel">
          <div className="flex items-center justify-between gap-3">
            <p className="flex items-center gap-1.5 text-xs font-medium text-brand">
              <CalendarClock className="size-3.5" />
              今日上下文
            </p>
            {brief ? (
              <span className="rounded-full border border-foreground/12 bg-card px-2 py-0.5 text-3xs text-muted-foreground">
                {brief.pending ? "待签收" : "已定稿"} · {brief.timeLabel}
              </span>
            ) : null}
          </div>

          {brief ? (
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
                    href="/tasks#review"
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
              </div>
            </>
          ) : (
            <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-muted-foreground">
                还没有生成今天的内容。让 Agent 扫一遍近两天的变更与待办，写一份《今日上下文》。
              </p>
              <QuickDispatch
                kind="daily_brief"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90 disabled:opacity-50"
              >
                生成今日上下文
              </QuickDispatch>
            </div>
          )}
        </section>

        {suggestions.length > 0 ? (
          <div className="mt-4">
            <SuggestionBar suggestions={suggestions} />
          </div>
        ) : null}

        <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
          {/* 待签收 */}
          <section>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold tracking-tight text-foreground">待签收</h2>
              <Link
                href="/tasks#review"
                className="text-2xs text-muted-foreground transition hover:text-foreground"
              >
                查看全部
              </Link>
            </div>
            {pendingItems.length === 0 ? (
              <p className="mt-3 rounded-xl border border-dashed border-foreground/15 px-3 py-6 text-center text-xs text-muted-foreground">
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

          {/* 库状态 */}
          <aside className="space-y-3">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">库的状态</h2>
            <div className="rounded-xl border border-foreground/10 bg-card px-3 py-3">
              <p className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <Inbox className="size-3.5" />
                收件箱草稿
              </p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                {signals.inboxCount}
              </p>
              <p className="mt-0.5 text-3xs text-muted-foreground/70">
                {signals.inboxCount > 0 ? "可交给收件箱整理" : "暂无草稿"}
              </p>
            </div>
            <div className="rounded-xl border border-foreground/10 bg-card px-3 py-3">
              <p className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <CheckCircle2 className="size-3.5" />
                待签收提案
              </p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                {signals.pendingProposals}
              </p>
              <p className="mt-0.5 text-3xs text-muted-foreground/70">签收后才写进文档库</p>
            </div>
            <div className="rounded-xl border border-foreground/10 bg-card px-3 py-3">
              <p className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <MessageSquare className="size-3.5" />
                未读评论
              </p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
                {signals.unreadComments}
              </p>
              <p className="mt-0.5 text-3xs text-muted-foreground/70">
                {signals.unreadComments > 0 ? "共享文档里有新讨论" : "没有新评论"}
              </p>
            </div>
          </aside>
        </div>
      </main>
    </AppShell>
  );
}
