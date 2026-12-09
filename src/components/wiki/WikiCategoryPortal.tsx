import type { ReactNode } from "react";
import Link from "next/link";
import { BookOpen, Boxes, Clock, FolderTree, Wrench } from "lucide-react";

import { CategoryMark } from "@/components/wiki/CategoryMark";
import { IndexRebuildButton } from "@/components/wiki/IndexRebuildButton";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import { TopicWall } from "@/components/wiki/TopicWall";
import type { WikiCatalogPage } from "@/components/wiki/types";
import { formatRelativeTime } from "@/lib/format";
import { categoryHref, type WikiRecentUpdate } from "@/lib/wiki/navigation";
import { categoryAccentVar } from "@/lib/wiki/style";
import type { TopicCard, TopicCategory, TopicStatus } from "@/lib/wiki/topics";
import { cn } from "@/lib/utils";

/**
 * 分类门户页的正身与右栏（docs/Wiki主界面重构方案.md §6.5）。
 *
 * 一个分类一张完整落地页：头部统计 + 状态筛选 + 主题墙；
 * 右栏给同空间其它分类与本分类更新流，左栏由 WikiShell 常驻。
 */
export function WikiCategoryPortal({
  category,
  topics,
  totalCount,
  sourceCount,
  latestUpdatedAt,
  status,
  baseHref,
  statusCounts,
}: {
  category: TopicCategory;
  topics: TopicCard[];
  totalCount: number;
  sourceCount: number;
  latestUpdatedAt: number | null;
  status?: TopicStatus;
  baseHref: string;
  statusCounts: Array<{ key: TopicStatus; count: number }>;
}) {
  const filters: Array<{ key?: TopicStatus; label: string; count: number }> = [
    { label: "全部", count: totalCount },
    ...statusCounts.map((item) => ({
      key: item.key,
      label: STATUS_LABEL[item.key],
      count: item.count,
    })),
  ];

  return (
    <div className="space-y-5">
      <section className="rise-in rounded-xl border border-foreground/10 bg-card/70 p-4 shadow-panel">
        <div className="flex items-center gap-3">
          <CategoryMark
            categoryKey={category.key}
            categoryName={category.name}
            className="size-12 rounded-xl"
            iconClassName="size-6"
          />
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold tracking-tight text-foreground">
              {category.name}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {totalCount} 个主题
              <span aria-hidden> · </span>
              覆盖 {sourceCount} 篇来源
              {latestUpdatedAt ? (
                <>
                  <span aria-hidden> · </span>
                  最近更新 {formatRelativeTime(latestUpdatedAt)}
                </>
              ) : null}
            </p>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5 print:hidden">
          {filters.map((filter) => {
            const active = status === filter.key;
            const href = filter.key ? `${baseHref}?status=${filter.key}` : baseHref;
            return (
              <Link
                key={filter.key ?? "all"}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "rounded-lg border px-2 py-1 text-2xs transition",
                  active
                    ? "border-brand/40 bg-brand/10 text-brand"
                    : "border-foreground/12 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground",
                )}
              >
                {filter.label}
                <span className="ml-1 tabular-nums opacity-60">{filter.count}</span>
              </Link>
            );
          })}
        </div>
      </section>

      {topics.length > 0 ? (
        <TopicWall
          topics={topics}
          title={status ? `${STATUS_LABEL[status]}的主题` : "全部主题"}
          hint="点开是浓缩结论；来源文档在主题页里逐条可追溯。"
        />
      ) : (
        <p className="rounded-xl border border-dashed border-foreground/15 px-4 py-6 text-center text-xs text-muted-foreground">
          这个筛选下还没有主题页。
          {status ? (
            <Link href={baseHref} className="ml-1 text-brand hover:underline">
              查看全部
            </Link>
          ) : null}
        </p>
      )}
    </div>
  );
}

export function WikiCategoryRail({
  category,
  siblings,
  recentUpdates,
  indexPages,
  sourceCount,
  totalCount,
  latestUpdatedAt,
}: {
  category: TopicCategory;
  siblings: TopicCategory[];
  recentUpdates: WikiRecentUpdate[];
  indexPages: WikiCatalogPage[];
  sourceCount: number;
  totalCount: number;
  latestUpdatedAt: number | null;
}) {
  return (
    // 同 WikiRail：max-h 面板，短页面不被撑出滚动条。
    <aside className="min-w-0 self-start print:hidden lg:sticky lg:top-[122px] lg:flex lg:max-h-[calc(100dvh-122px)] lg:flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        <RailSection title="分类概况" icon={<Boxes className="size-3.5 text-muted-foreground" />}>
          <dl className="grid grid-cols-2 gap-1.5 text-2xs">
            <Fact label="主题" value={totalCount} />
            <Fact label="来源文档" value={sourceCount} />
          </dl>
          {latestUpdatedAt ? (
            <p className="mt-2 text-3xs text-muted-foreground">
              最近更新 {formatRelativeTime(latestUpdatedAt)}
            </p>
          ) : null}
        </RailSection>

        {recentUpdates.length > 0 ? (
          <RailSection title="本分类更新" icon={<Clock className="size-3.5 text-brand" />}>
            <ol className="relative space-y-1 border-l border-foreground/10 pl-3">
              {recentUpdates.map((update) => (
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
                      {formatRelativeTime(update.updatedAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          </RailSection>
        ) : null}

        {siblings.length > 0 ? (
          <RailSection title="同空间分类" icon={<FolderTree className="size-3.5 text-muted-foreground" />}>
            <ul className="space-y-0.5">
              {siblings.map((item) => (
                <li key={item.key}>
                  <Link
                    href={categoryHref(item.key)}
                    className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-2xs text-muted-foreground transition hover:bg-secondary/50 hover:text-foreground"
                  >
                    <span
                      aria-hidden
                      className="size-1.5 shrink-0 rounded-full"
                      style={{ background: `hsl(var(${categoryAccentVar(item.key)}))` }}
                    />
                    <span className="truncate">{item.name}</span>
                    <span className="ml-auto text-3xs tabular-nums opacity-60">{item.docCount}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </RailSection>
        ) : null}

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
          <div className="mt-2">
            <IndexRebuildButton className="w-full justify-center" />
          </div>
        </RailSection>
      </div>
    </aside>
  );
}

const STATUS_LABEL: Record<TopicStatus, string> = {
  ok: "正常",
  partial: "部分完成",
  stale: "可能过期",
  broken: "引用失效",
  empty: "来源不足",
};

function Fact({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 rounded-lg bg-secondary/40 px-2 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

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
