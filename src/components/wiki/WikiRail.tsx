import type { ReactNode } from "react";
import Link from "next/link";
import {
  AlertCircle,
  BookOpen,
  Boxes,
  Clock,
  RefreshCw,
  Sparkles,
  Wrench,
} from "lucide-react";

import { CategoryMark } from "@/components/wiki/CategoryMark";
import { CompileTopicButton } from "@/components/wiki/CompileTopicButton";
import { IndexRebuildButton } from "@/components/wiki/IndexRebuildButton";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import type { WikiCatalogPage } from "@/components/wiki/types";
import { formatRelativeTime } from "@/lib/format";
import type { WikiRecentUpdate } from "@/lib/wiki/navigation";
import type { PendingTopic, TopicIndex } from "@/lib/wiki/topics";

/**
 * Wiki 右信息栏（docs/Wiki主界面重构方案.md §6.4）：
 * 知识库概况 → 最新主题更新 → 待处理 → 维护。
 *
 * 与中栏「最近更新」同源但用途不同：中栏给浏览，右栏给"刚刚发生了什么"，
 * 因此限制条数、只保留标题/分类/时间/状态点。≥1024px 吸顶。
 */
export function WikiRail({
  stats,
  recentUpdates,
  pending,
  draftCount,
  staleCount,
  indexPages,
}: {
  stats: TopicIndex["stats"];
  recentUpdates: WikiRecentUpdate[];
  pending: PendingTopic[];
  draftCount: number;
  staleCount: number;
  indexPages: WikiCatalogPage[];
}) {
  return (
    // 与左栏同口径：max-h 面板，内容短时跟随内容高度，不把短页面撑出滚动条；
    // top 与壳的真实初始位置（122px）对齐。
    <aside className="min-w-0 self-start print:hidden lg:sticky lg:top-[122px] lg:flex lg:max-h-[calc(100dvh-122px)] lg:flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        <RailSection title="知识库概况" icon={<Boxes className="size-3.5 text-muted-foreground" />}>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-2xs">
            <Fact label="主题" value={stats.topicCount} />
            <Fact label="覆盖文档" value={`${stats.coveredDocs}/${stats.totalDocs}`} />
            <Fact label="待编译" value={stats.pendingCount} />
            <Fact label="草稿" value={draftCount} />
          </dl>
          {stats.lastCompiledAt ? (
            <p className="mt-2 text-3xs text-muted-foreground">
              最近编译 {formatRelativeTime(stats.lastCompiledAt)}
            </p>
          ) : null}
        </RailSection>

        {recentUpdates.length > 0 ? (
          <RailSection title="最新主题更新" icon={<Clock className="size-3.5 text-brand" />}>
            <ol className="relative space-y-1 border-l border-foreground/10 pl-3">
              {recentUpdates.slice(0, 8).map((update) => (
                <li key={update.id} className="relative">
                  <span
                    aria-hidden
                    className="absolute -left-[15px] top-2 size-1.5 rounded-full bg-brand/60"
                  />
                  <Link href={`/docs/${update.id}`} className="group block min-w-0">
                    <span className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-xs text-foreground transition group-hover:text-brand">
                        {update.title}
                      </span>
                      <StatusDot status={update.status} />
                    </span>
                    <span className="mt-0.5 block text-3xs text-muted-foreground">
                      {update.categoryName} · {formatRelativeTime(update.updatedAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
            <Link
              href="/docs/wiki/updates"
              className="mt-2 inline-flex text-2xs text-muted-foreground transition hover:text-foreground"
            >
              全部更新 →
            </Link>
          </RailSection>
        ) : null}

        <RailSection title="待处理" icon={<AlertCircle className="size-3.5 text-brand" />}>
          <ul className="space-y-1 text-2xs">
            <PendingLine href="/docs/all" label="草稿" count={draftCount} />
            <PendingLine href="/docs/wiki/updates" label="可能过期" count={staleCount} />
            <PendingLine href="#wiki-rail-pending" label="待编译" count={pending.length} />
          </ul>
          {pending.length > 0 ? (
            <ul id="wiki-rail-pending" className="mt-2 space-y-1.5">
              {pending.slice(0, 3).map((item) => (
                <li
                  key={item.tag}
                  className="flex min-w-0 items-center gap-1.5 rounded-lg border border-foreground/10 bg-card px-2 py-1.5"
                >
                  <Sparkles className="size-3 shrink-0 text-brand" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-2xs text-foreground">{item.tag}</span>
                  <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
                    {item.docCount} 篇
                  </span>
                  <CompileTopicButton tag={item.tag} />
                </li>
              ))}
            </ul>
          ) : null}
        </RailSection>

        <RailSection title="维护" icon={<Wrench className="size-3.5 text-muted-foreground" />}>
          {indexPages.length > 0 ? (
            <ul className="space-y-0.5">
              {indexPages.map((page) => (
                <li key={page.id}>
                  <Link
                    href={`/docs/${page.id}`}
                    className="flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-2xs text-muted-foreground transition hover:bg-secondary/50 hover:text-foreground"
                  >
                    <BookOpen className="size-3 shrink-0" aria-hidden />
                    <span className="truncate">{page.title}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-2xs text-muted-foreground">还没有自动生成的完整索引。</p>
          )}
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            <Link href="/docs/graph" className={TOOL_CLASS}>
              <RefreshCw className="size-3.5" aria-hidden />
              图谱
            </Link>
            <IndexRebuildButton className="w-full justify-center px-2 py-2 text-2xs" />
          </div>
        </RailSection>
      </div>
    </aside>
  );
}

function Fact({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 rounded-lg bg-secondary/40 px-2 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

function PendingLine({ href, label, count }: { href: string; label: string; count: number }) {
  return (
    <li>
      <Link
        href={href}
        className="flex items-center justify-between rounded-lg px-1.5 py-1 text-muted-foreground transition hover:bg-secondary/50 hover:text-foreground"
      >
        <span>{label}</span>
        <span className="tabular-nums">{count}</span>
      </Link>
    </li>
  );
}

const TOOL_CLASS =
  "flex items-center justify-center gap-1.5 rounded-lg border border-foreground/10 bg-card px-2 py-2 text-2xs text-foreground transition hover:border-brand/40 hover:text-brand";

function RailSection({
  title,
  icon,
  children,
}: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rise-in rounded-xl border border-foreground/10 bg-card/70 p-3.5 shadow-panel">
      <h2 className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
        {icon}
        {title}
      </h2>
      <div className="mt-2.5">{children}</div>
    </section>
  );
}
