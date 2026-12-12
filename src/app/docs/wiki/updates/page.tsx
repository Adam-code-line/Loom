import Link from "next/link";
import { redirect } from "next/navigation";
import { Clock } from "lucide-react";

import { ActivityBell } from "@/components/docs/ActivityBell";
import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { SpaceSwitcher } from "@/components/knowledge/SpaceSwitcher";
import { AppShell } from "@/components/layout/AppShell";
import { CategoryMark } from "@/components/wiki/CategoryMark";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { WikiRail } from "@/components/wiki/WikiRail";
import { formatRelativeTime } from "@/lib/format";
import { sessionUser } from "@/lib/session";
import {
  ALL_SPACE_KEY,
  buildRecentUpdates,
  buildSpaceOptions,
  categoriesForSpace,
  parseWikiQuery,
  pickCommonPages,
  pickMergeTopics,
  spaceLabel,
  topicsForSpace,
} from "@/lib/wiki/navigation";
import { loadKnowledgeBadges, loadTopicIndex } from "@/lib/wiki/load";
import { WIKI_INDEX_LIMITS } from "@/lib/wiki/limits";
import { cn } from "@/lib/utils";

/**
 * 全部更新 /docs/wiki/updates（docs/04-知识区与Wiki/Wiki主界面重构方案.md §十 P2）。
 *
 * 首页「最近更新」只给 8 条；这里按空间/分类展开到 100 条，
 * 是时间维度的索引页。数据仍来自同一份 TopicIndex，不额外建表。
 */
export const dynamic = "force-dynamic";

const UPDATE_LIMIT = 100;

export default async function WikiUpdatesPage({
  searchParams,
}: {
  searchParams: Promise<{ space?: string; cat?: string }>;
}) {
  const params = await searchParams;
  const user = await sessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/docs/wiki/updates")}`);

  const [bundle, badges] = await Promise.all([
    loadTopicIndex(user.id, { withInFlight: true }),
    loadKnowledgeBadges(user.id),
  ]);
  const index = bundle.index;
  const query = parseWikiQuery(params, index.categories);
  const spaceOptions = buildSpaceOptions(index.categories);
  const currentSpace = spaceLabel(index.categories, query.space);
  const categories = categoriesForSpace(index.categories, query.space);
  const spaceTopics = topicsForSpace(index.topics, index.categories, query.space);
  const activeCategory = query.category
    ? categories.find((category) => category.key === query.category)
    : undefined;
  const scopedTopics = activeCategory
    ? spaceTopics.filter((card) => card.categoryKey === activeCategory.key)
    : spaceTopics;
  const updates = buildRecentUpdates(scopedTopics, UPDATE_LIMIT);
  const commonPages = pickCommonPages(spaceTopics, 5);
  const recentForRail = buildRecentUpdates(spaceTopics, 8);
  const indexPages = bundle.indexPages;

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[
          { label: "知识库", href: "/docs/wiki" },
          ...(currentSpace ? [{ label: currentSpace }] : []),
          { label: "最近更改" },
        ]}
        meta={
          <span className="shrink-0 text-xs text-muted-foreground">
            {/* 列表上限只表达展示条数，不能写成"一共只有这么多"。 */}
            {updates.length >= UPDATE_LIMIT ? `最近 ${UPDATE_LIMIT} 条` : `${updates.length} 条`}
          </span>
        }
        actions={
          <>
            <WikiImportButton />
            <WikiClipButton />
            <ActivityBell />
          </>
        }
      />
      <KnowledgeShell
        sidebar={
          <KnowledgeSidebar
            header={
              <SpaceSwitcher
                spaces={spaceOptions}
                activeSpace={query.space}
                totalTopics={index.stats.topicCount}
              />
            }
            space={query.space}
            view="updates"
            categories={categories}
            activeCategory={activeCategory?.key}
            commonPages={commonPages}
            unfiledCount={index.stats.unfiledCount}
            badges={badges}
          />
        }
        rail={
          <WikiRail
            stats={index.stats}
            recentUpdates={recentForRail}
            pending={index.pending}
            mergeTopics={pickMergeTopics(index.topics)}
            draftCount={index.stats.draftCount}
            staleCount={spaceTopics.filter((card) => card.status === "stale").length}
            indexPages={indexPages}
            inFlightCompileTags={bundle.inFlightCompileTags ?? []}
          />
        }
      >
        <div className="space-y-4">
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 print:hidden">
            <ScopeChip
              href={updatesHref(query.space)}
              label="全部"
              count={spaceTopics.length}
              active={!activeCategory}
            />
            {categories.map((category) => (
              <ScopeChip
                key={category.key}
                href={updatesHref(query.space, category.key)}
                label={category.name}
                count={category.docCount}
                active={activeCategory?.key === category.key}
              />
            ))}
          </div>

          {bundle.truncated.syntheses ? (
            <p className="text-3xs leading-relaxed text-amber-700 dark:text-amber-300">
              主题已超过 {WIKI_INDEX_LIMITS.syntheses} 个，最近更改只基于最近加载的主题，
              更早的更新可能不在列表中。
            </p>
          ) : null}

          {updates.length === 0 ? (
            <p className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center text-xs text-muted-foreground">
              这个范围内还没有主题更新。
            </p>
          ) : (
            <ol className="space-y-0.5">
              {updates.map((update) => (
                <li key={update.id}>
                  <Link
                    href={`/docs/${update.id}`}
                    className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-2 transition hover:bg-secondary/40"
                  >
                    <CategoryMark
                      categoryKey={update.categoryKey}
                      categoryName={update.categoryName}
                      className="size-6 rounded"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-foreground">
                        {update.title}
                      </span>
                      <span className="mt-0.5 block text-3xs text-muted-foreground">
                        {update.categoryName}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-3xs text-muted-foreground">
                      <Clock className="size-3" aria-hidden />
                      {formatRelativeTime(update.updatedAt)}
                    </span>
                    <StatusDot status={update.status} />
                  </Link>
                </li>
              ))}
            </ol>
          )}
        </div>
      </KnowledgeShell>
    </AppShell>
  );
}

function updatesHref(space: string, categoryKey?: string): string {
  const search = new URLSearchParams();
  if (space !== ALL_SPACE_KEY) search.set("space", space);
  if (categoryKey) search.set("cat", categoryKey);
  const query = search.toString();
  return query ? `/docs/wiki/updates?${query}` : "/docs/wiki/updates";
}

function ScopeChip({
  href,
  label,
  count,
  active,
}: {
  href: string;
  label: string;
  count: number;
  active: boolean;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-2xs transition",
        active
          ? "border-brand/40 bg-brand/10 text-brand"
          : "border-foreground/12 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground",
      )}
    >
      {label}
      <span className="tabular-nums opacity-60">{count}</span>
    </Link>
  );
}
