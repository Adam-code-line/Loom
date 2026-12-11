import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Loader2,
  Sparkles,
} from "lucide-react";

import { QuickDispatch } from "@/components/tasks/QuickDispatch";
import { CompileTopicButton } from "@/components/wiki/CompileTopicButton";
import type { WikiBriefView } from "@/components/wiki/types";
import type { PendingTopic } from "@/lib/wiki/topics";
import { cn } from "@/lib/utils";

/**
 * Wiki 首屏 hero：今日上下文占 2/3，待编译占 1/3（方案 §4.1/§4.3）。
 *
 * 空/生成中状态都收缩成提示带；只有「待签收 / 已定稿」才展开标题与预览。
 */
export function WikiHero({
  brief,
  pending,
}: {
  brief: WikiBriefView;
  pending: PendingTopic[];
}) {
  return (
    <div className="grid gap-3 lg:grid-cols-3">
      <BriefPanel brief={brief} className={pending.length > 0 ? "lg:col-span-2" : "lg:col-span-3"} />
      <PendingStrip items={pending} />
    </div>
  );
}

function BriefPanel({ brief, className }: { brief: WikiBriefView; className?: string }) {
  const stateLabel =
    brief.state === "active"
      ? brief.taskStatus === "queued"
        ? "排队中"
        : "生成中"
      : brief.state === "pending"
        ? "待签收"
        : brief.state === "doc"
          ? "已定稿"
          : "";

  return (
    <section
      className={cn(
        "rise-in rounded-2xl border border-brand/25 bg-brand/[0.04] px-4 py-3.5 shadow-panel",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 text-xs font-medium text-brand">
          <CalendarClock className="size-3.5" />
          今日上下文
        </p>
        {stateLabel ? (
          <span className="rounded-full border border-brand/25 bg-card px-2 py-0.5 text-3xs text-brand">
            {stateLabel}
            {brief.timeLabel ? ` · ${brief.timeLabel}` : ""}
          </span>
        ) : null}
      </div>

      {brief.state === "active" ? (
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
      ) : brief.state === "pending" || brief.state === "doc" ? (
        <>
          <h2 className="mt-1.5 line-clamp-1 text-base font-semibold tracking-tight text-foreground">
            {brief.title}
          </h2>
          <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
            {brief.preview || "（暂无内容预览）"}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {brief.state === "pending" ? (
              <Link
                href="/today?view=all#review"
                className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90"
              >
                <CheckCircle2 className="size-3" />
                去签收
              </Link>
            ) : brief.docId ? (
              <Link
                href={`/docs/${brief.docId}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90"
              >
                阅读全文 <ArrowRight className="size-3" />
              </Link>
            ) : null}
            {brief.isToday ? null : (
              <QuickDispatch
                kind="daily_brief"
                source="wiki"
                busyLabel="正在生成今日上下文…"
                className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 bg-card px-2.5 py-1 text-2xs font-medium text-foreground transition hover:border-brand/40 disabled:opacity-60"
              >
                刷新
              </QuickDispatch>
            )}
          </div>
        </>
      ) : (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            今天还没有上下文 · 让 Agent 扫一遍近两天的变更与待办。
          </p>
          <QuickDispatch
            kind="daily_brief"
            source="wiki"
            busyLabel="正在生成今日上下文…"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90 disabled:opacity-50"
          >
            生成今日上下文
          </QuickDispatch>
        </div>
      )}
    </section>
  );
}

/** 待编译药丸：最多先展示 3 个，更多用原生 details 原地展开（不跳页）。 */
function PendingStrip({ items }: { items: PendingTopic[] }) {
  if (items.length === 0) return null;
  const visible = items.slice(0, 3);
  const rest = items.slice(3);

  return (
    <section
      className="rise-in flex flex-col rounded-2xl border border-dashed border-foreground/15 bg-card/50 px-4 py-3.5"
      style={{ animationDelay: "40ms" }}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <Sparkles className="size-3.5 text-brand" />
          待生成主题
        </h2>
        <span className="text-3xs tabular-nums text-muted-foreground">{items.length}</span>
      </div>
      <p className="mt-0.5 text-3xs text-muted-foreground">同主题文档够了，还没有主题页</p>

      <ul className="mt-2 space-y-1.5">
        {visible.map((item) => (
          <PendingRow key={item.tag} item={item} />
        ))}
      </ul>

      {rest.length > 0 ? (
        <details className="group mt-1.5">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-3xs text-muted-foreground transition hover:text-foreground [&::-webkit-details-marker]:hidden">
            还有 {rest.length} 个
            <ChevronDown className="size-3 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" />
          </summary>
          <ul className="mt-1.5 space-y-1.5">
            {rest.map((item) => (
              <PendingRow key={item.tag} item={item} />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function PendingRow({ item }: { item: PendingTopic }) {
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-foreground/10 bg-card px-2.5 py-1.5">
      <span className="min-w-0 flex-1 truncate text-xs text-foreground">{item.tag}</span>
      <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">{item.docCount} 篇</span>
      <CompileTopicButton tag={item.tag} />
    </li>
  );
}
