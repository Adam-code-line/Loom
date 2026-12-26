import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Inbox,
  Loader2,
  MessageCircle,
  RotateCw,
  Sparkles,
  type LucideIcon,
} from "lucide-react";

import { QuickDispatch } from "@/components/tasks/QuickDispatch";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { TASK_CHAT_PROMPTS, taskChatHref } from "@/lib/agent/chat-prompts";
import type { TodayAction, TodayActionKind, TodayActivity, TodayDigest } from "@/lib/today/digest";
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
          {digest.state === "ready" ? (
            <>
              <Actions digest={digest} />
              <ActivityLine activity={digest.activity} />
              <FollowUps questions={digest.followUps} />
            </>
          ) : null}
        </>
      )}
      {digest.state === "cold_start" ? null : <Footer brief={digest.brief} />}
    </section>
  );
}

function Header({ digest }: { digest: TodayDigest }) {
  const { state, brief, verdict } = digest;
  const badge =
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

/**
 * 变化行：7 日柱状图 + 三级计数 + 更新面板入口（明细仍归更新面板，§6.1 第 3 条）。
 *
 * 每根柱子就是一个可聚焦的链接，悬浮 / 键盘聚焦时浮出当天的更新摘要——
 * 数据与更新面板同源（`listWikiUpdates`），点一下滚到「最近更新」看完整明细。
 */
function ActivityLine({ activity }: { activity: TodayActivity }) {
  const total = activity.days.reduce((sum, day) => sum + day.count, 0);
  if (total === 0) return null;
  const max = Math.max(1, ...activity.days.map((day) => day.count));
  return (
    <div className="mt-3 flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
      <div className="flex items-end gap-2.5">
        <div className="flex items-end gap-1.5">
          {activity.days.map((day, index) => (
            <ActivityBar
              key={day.label}
              day={day}
              max={max}
              index={index}
              lastIndex={activity.days.length - 1}
            />
          ))}
        </div>
        <span className="pb-4 text-3xs text-muted-foreground">
          近 7 天 {total} 处更新{activity.truncated ? "（已截断）" : ""}
        </span>
      </div>
      <span className="flex items-center gap-2 pb-4 text-3xs text-muted-foreground">
        <span className="tabular-nums">
          主题 {activity.byLevel.topic} · 文档 {activity.byLevel.doc} · 索引 {activity.byLevel.index}
        </span>
        <Link href="#wiki-updates" className="text-brand hover:underline">
          查看最近更新 ↓
        </Link>
      </span>
    </div>
  );
}

/** 一天一根柱子：高度按当天热度，悬浮出当天条目摘要，点击滚到更新面板。 */
function ActivityBar({
  day,
  max,
  index,
  lastIndex,
}: {
  day: TodayActivity["days"][number];
  max: number;
  index: number;
  lastIndex: number;
}) {
  const isToday = index === lastIndex;
  const isEmpty = day.count === 0;
  const heightPercent = isEmpty ? 6 : Math.max(12, Math.round((day.count / max) * 100));
  // 浮层宽 224px ≈ 整组柱子宽度，首尾各两天向内对齐，避免贴边被裁。
  const align =
    index <= 1
      ? "left-0"
      : index >= lastIndex - 1
        ? "right-0"
        : "left-1/2 -translate-x-1/2";
  const hiddenCount = day.count - day.items.length;

  return (
    <Link
      href="#wiki-updates"
      aria-label={`${day.label} 有 ${day.count} 处更新，查看最近更新`}
      className="group/day relative flex w-7 flex-col items-center gap-1"
    >
      <span className="flex h-12 w-full items-end justify-center">
        <span
          className={cn(
            "w-4 origin-bottom rounded-t-sm transition-[height,opacity,transform] duration-base ease-weave",
            "motion-safe:group-hover/day:-translate-y-0.5 motion-safe:group-focus-visible/day:-translate-y-0.5",
            "motion-reduce:transition-none",
            isEmpty ? "opacity-40 group-hover/day:opacity-60" : "opacity-85 group-hover/day:opacity-100",
          )}
          style={{
            height: `${heightPercent}%`,
            background: isEmpty ? undefined : "hsl(var(--chart-1))",
          }}
        />
      </span>
      <span
        className={cn(
          "text-3xs tabular-nums",
          isToday ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {day.weekday}
      </span>

      <div
        role="tooltip"
        className={cn(
          "pointer-events-none absolute bottom-full z-30 mb-1 w-56 translate-y-1 rounded-xl border border-foreground/10 bg-popover p-2 opacity-0 shadow-panel transition-[opacity,transform] duration-base ease-weave",
          "group-hover/day:translate-y-0 group-hover/day:opacity-100",
          "group-focus-visible/day:translate-y-0 group-focus-visible/day:opacity-100",
          "motion-reduce:transition-none",
          align,
        )}
      >
        <p className="flex items-baseline justify-between gap-2">
          <span className="text-2xs font-medium text-foreground">
            {day.label} · 周{day.weekday}
          </span>
          <span className="text-3xs tabular-nums text-muted-foreground">{day.count} 处更新</span>
        </p>
        {day.items.length > 0 ? (
          <ul className="mt-1.5 space-y-1">
            {day.items.map((item) => (
              <li key={item.id} className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className="size-1 shrink-0 rounded-full"
                  style={{ background: "hsl(var(--chart-1))" }}
                />
                <span className="min-w-0 flex-1 truncate text-2xs text-foreground">
                  {item.title}
                </span>
                <span className="shrink-0 text-3xs text-muted-foreground">{item.kindLabel}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 text-3xs text-muted-foreground">这一天没有记录到条目。</p>
        )}
        {hiddenCount > 0 ? (
          <p className="mt-1 text-3xs text-muted-foreground">还有 {hiddenCount} 处…</p>
        ) : null}
        <p className="mt-1.5 border-t border-foreground/10 pt-1 text-3xs text-brand">
          查看最近更新 ↓
        </p>
      </div>
    </Link>
  );
}

/** 接着问：把今日信号带回对话（理念② 文档反哺对话），点击走既有首条发送通路。 */
function FollowUps({ questions }: { questions: string[] }) {
  if (questions.length === 0) return null;
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
      <span className="text-3xs text-muted-foreground">接着问</span>
      {questions.map((question) => (
        <Link
          key={question}
          href={taskChatHref(question)}
          className="inline-flex max-w-full items-center gap-1 rounded-full border border-foreground/12 bg-card px-2 py-0.5 text-3xs text-foreground transition hover:border-brand/40"
        >
          <MessageCircle className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{question}</span>
        </Link>
      ))}
    </div>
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
