import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Inbox,
  Loader2,
  RotateCw,
  Sparkles,
  type LucideIcon,
} from "lucide-react";

import { QuickDispatch } from "@/components/tasks/QuickDispatch";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { TASK_CHAT_PROMPTS, taskChatHref } from "@/lib/agent/chat-prompts";
import type { TodayAction, TodayActionKind, TodayDigest } from "@/lib/today/digest";
import { cn } from "@/lib/utils";
import { WIKI_SEED_PROMPTS } from "@/lib/wiki/seed-prompts";

/**
 * 知识库首页「今日上下文」（docs/04-知识区与Wiki/今日上下文重构方案.md §5.2）。
 *
 * 四层信息：头部（状态徽标）→ 一句总评 → ≤3 张动作卡 → 简报入口。
 * 三种特殊态：`cold_start` 给三个入库动作、`quiet` 说「今天没有变化」、
 * `working` 只显示进度——都不用跑模型，也不重复更新面板的明细（§6.1 第 3 条）。
 */
export function WikiToday({ digest }: { digest: TodayDigest }) {
  return (
    <section className="rise-in rounded-2xl border border-brand/25 bg-brand/[0.04] px-4 py-3.5 shadow-panel">
      <Header digest={digest} />
      {digest.state === "cold_start" ? (
        <ColdStart />
      ) : digest.state === "working" ? (
        <Working brief={digest.brief} />
      ) : (
        <>
          <p className="mt-1.5 text-sm leading-relaxed text-foreground">{digest.verdict.text}</p>
          {digest.state === "ready" ? <Actions digest={digest} /> : null}
        </>
      )}
      {digest.state === "cold_start" ? null : <Footer brief={digest.brief} />}
    </section>
  );
}

function Header({ digest }: { digest: TodayDigest }) {
  const { state, brief, verdict } = digest;
  let badge =
    state === "working"
      ? brief.taskStatus === "queued"
        ? "排队中"
        : "生成中"
      : state === "cold_start"
        ? "刚开始"
        : state === "quiet"
          ? "今天没有变化"
          : verdict.source === "brief"
            ? brief.timeLabel
              ? `AI 总评 · ${brief.timeLabel}`
              : "AI 总评"
            : "今日速览";

  return (
    <div className="flex items-center justify-between gap-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-brand">
        <CalendarClock className="size-3.5" />
        今日上下文 · {digest.dateLabel}
      </p>
      {badge ? (
        <span className="rounded-full border border-brand/25 bg-card px-2 py-0.5 text-3xs text-brand">
          {badge}
        </span>
      ) : null}
    </div>
  );
}

/** 冷启动：复用三个既有入库入口，不新造建库通路（§5.1）。 */
function ColdStart() {
  const seed = WIKI_SEED_PROMPTS[0];
  return (
    <div className="mt-2">
      <p className="text-xs leading-relaxed text-muted-foreground">
        库还空着。先放进几篇文档，这里就会开始告诉你「哪些主题值得整理、哪些结论已经过期」。
      </p>
      <div className="mt-2.5 grid gap-2 sm:grid-cols-3">
        <WikiImportButton className="w-full justify-center py-2" />
        <WikiClipButton className="w-full justify-center py-2" />
        {seed ? (
          <Link
            href={taskChatHref(seed.prompt)}
            title={seed.description}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-foreground/12 bg-card px-2 py-2 text-xs text-foreground transition hover:border-brand/40"
          >
            <Sparkles className="size-3.5 text-brand" aria-hidden />
            让 AI 起草主题页
          </Link>
        ) : null}
      </div>
    </div>
  );
}

function Working({ brief }: { brief: TodayDigest["brief"] }) {
  return (
    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin text-brand" />
        正在汇总近两天的变更与待办…
      </span>
      {brief.taskId ? (
        <Link href={`/tasks/${brief.taskId}`} className="text-2xs text-brand hover:underline">
          查看任务进度 →
        </Link>
      ) : null}
    </div>
  );
}

function Actions({ digest }: { digest: TodayDigest }) {
  if (digest.actions.length === 0) return null;
  return (
    <div className="mt-3">
      <div className="grid gap-2 sm:grid-cols-3">
        {digest.actions.map((action, index) => (
          <ActionCard key={action.kind} action={action} index={index} />
        ))}
      </div>
      {digest.remainingActionKinds > 0 ? (
        <p className="mt-1.5 text-3xs text-muted-foreground">
          还有 {digest.remainingActionKinds} 类待处理事项，见右栏「待处理」。
        </p>
      ) : null}
      {digest.indexTruncated ? (
        <p className="mt-1 text-3xs text-muted-foreground">
          主题统计基于最近若干篇文档，数字为下界。
        </p>
      ) : null}
    </div>
  );
}

function ActionCard({ action, index }: { action: TodayAction; index: number }) {
  const meta = ACTION_META[action.kind];
  const Icon = meta.icon;
  return (
    <Link
      href={meta.href}
      className="group flex items-start gap-2.5 rounded-xl border border-foreground/10 bg-card px-3 py-2.5 transition hover:border-brand/35"
      style={{ animationDelay: `${index * 40}ms` }}
    >
      <Icon className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5">
          <span className="text-base font-semibold tabular-nums text-foreground">{action.count}</span>
          <span className="truncate text-3xs text-muted-foreground">{meta.unit}</span>
        </span>
        <span className="mt-0.5 flex items-center gap-1 text-2xs text-brand">
          {meta.verb}
          <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
        </span>
      </span>
    </Link>
  );
}

/** 页脚：简报入口与手动刷新（手动派发不受成本闸限制）。 */
function Footer({ brief }: { brief: TodayDigest["brief"] }) {
  const hasBrief = brief.state === "doc" && Boolean(brief.docId);
  const hasPending = brief.state === "pending";
  const canGenerate = brief.state === "empty";
  const canRefresh = brief.state !== "active" && !brief.isToday;
  if (!hasBrief && !hasPending && !canGenerate && !canRefresh) return null;

  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-brand/15 pt-2">
      <span className="flex flex-wrap items-center gap-2 text-2xs">
        {hasBrief ? (
          <Link href={`/docs/${brief.docId}`} className="text-brand hover:underline">
            完整简报 →
          </Link>
        ) : null}
        {hasPending ? (
          <Link href="/today?view=all#review" className="text-brand hover:underline">
            简报待签收 →
          </Link>
        ) : null}
        {canGenerate ? (
          <QuickDispatch
            kind="daily_brief"
            className="text-brand transition hover:opacity-80"
          >
            生成今日上下文
          </QuickDispatch>
        ) : null}
      </span>
      {canRefresh ? (
        <QuickDispatch
          kind="daily_brief"
          prompt="帮我刷新今天的上下文简报。"
          className="inline-flex items-center gap-1 rounded-lg border border-foreground/12 bg-card px-2 py-1 text-2xs text-foreground transition hover:border-brand/40"
        >
          <RotateCw className="size-3" aria-hidden />
          刷新
        </QuickDispatch>
      ) : null}
    </div>
  );
}

/** 动作卡文案与跳转（`Record<Union, …>` 穷尽，新增动作类型编译报错）。 */
const ACTION_META: Record<
  TodayActionKind,
  { unit: string; verb: string; href: string; icon: LucideIcon }
> = {
  pending_proposals: {
    unit: "条提案待签收",
    verb: "去签收",
    href: "/today?view=all#review",
    icon: CheckCircle2,
  },
  inbox_drafts: {
    unit: "份草稿待整理",
    verb: "让 AI 整理",
    href: taskChatHref(TASK_CHAT_PROMPTS.inbox_triage),
    icon: Inbox,
  },
  stale_topics: {
    unit: "个主题页已过期",
    verb: "重新编译",
    href: taskChatHref("帮我重新编译已过期的主题页：来源文档有更新，结论可能已经过时。"),
    icon: RotateCw,
  },
  wiki_issues: {
    unit: "个体检问题待处理",
    verb: "去处理",
    href: "/docs/wiki/issues",
    icon: AlertCircle,
  },
  pending_topics: {
    unit: "个标签簇可生成主题",
    verb: "去生成",
    href: taskChatHref(TASK_CHAT_PROMPTS.wiki_compile),
    icon: Sparkles,
  },
};
