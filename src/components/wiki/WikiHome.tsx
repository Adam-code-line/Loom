import Link from "next/link";
import { ArrowRight, FileText, Sparkles } from "lucide-react";

import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { SpaceSwitcher } from "@/components/knowledge/SpaceSwitcher";
import { DedupBriefButton } from "@/components/tasks/DedupBriefButton";
import { TaskAutoRefresh } from "@/components/tasks/TaskAutoRefresh";
import { TopicWall } from "@/components/wiki/TopicWall";
import { UnfiledDisclosure } from "@/components/wiki/UnfiledDisclosure";
import { WikiHero } from "@/components/wiki/WikiHero";
import { WikiIndexDirectory } from "@/components/wiki/WikiIndexDirectory";
import { WikiIndexTreeNav } from "@/components/wiki/WikiIndexTreeNav";
import {
  WikiCategoryPortals,
  WikiFeaturedTopics,
  WikiRecentUpdates,
} from "@/components/wiki/WikiHomeSections";
import { WikiRail } from "@/components/wiki/WikiRail";
import type { WikiBriefView, WikiCatalogPage } from "@/components/wiki/types";
import { formatRelativeTime } from "@/lib/format";
import type { WikiIndexNav } from "@/lib/wiki/index-nav";
import {
  buildRecentUpdates,
  buildSpaceOptions,
  categoriesForSpace,
  countTopicsByStatus,
  groupCategoryPortals,
  pickCommonPages,
  pickFeaturedTopics,
  pickMergeTopics,
  topicsForSpace,
  type WikiQuery,
} from "@/lib/wiki/navigation";
import type { KnowledgeBadges } from "@/lib/wiki/load";
import { WIKI_INDEX_LIMITS, type WikiIndexTruncated } from "@/lib/wiki/limits";
import type { TopicCard, TopicIndex, TopicStatus } from "@/lib/wiki/topics";

/**
 * Wiki 首页主体（docs/04-知识区与Wiki/Wiki主界面重构方案.md §6）。
 *
 * 空间选择器 + 常驻左栏 + 中栏门户（精选主题 / 分类门户 / 最近更新）
 * + 右栏（概况 / 更新流 / 待处理 / 维护）。
 * `?cat=` 旧链接退化为「单分类聚焦」；`?view=all` 展示当前空间全部主题墙。
 * 所有数字来自 RSC 传入的 TopicIndex，组件只做纯派生。
 */
export function WikiHome({
  index,
  indexNav,
  brief,
  duplicateBriefCount,
  query,
  indexPages,
  badges,
  inFlightCompileTags = [],
  truncated,
}: {
  index: TopicIndex;
  /** 统一索引树投影：左栏知识目录与中栏索引门户的主结构。 */
  indexNav: WikiIndexNav;
  brief: WikiBriefView;
  duplicateBriefCount: number;
  query: WikiQuery;
  indexPages?: WikiCatalogPage[];
  badges: KnowledgeBadges;
  /** 在途 wiki_compile 的 tag：右栏按钮显示「处理中…」。 */
  inFlightCompileTags?: string[];
  /** 列表上限截断标记：为 true 时首页明确提示「仅统计最近 N 篇」。 */
  truncated?: WikiIndexTruncated;
}) {
  const { stats } = index;
  const spaceOptions = buildSpaceOptions(index.categories);
  const space = query.space;
  const categories = categoriesForSpace(index.categories, space);
  const spaceTopics = topicsForSpace(index.topics, index.categories, space);
  const activeCategory = query.category
    ? categories.find((category) => category.key === query.category)
    : undefined;
  const focusTopics = activeCategory
    ? spaceTopics.filter((card) => card.categoryKey === activeCategory.key)
    : [];
  const commonPages = pickCommonPages(spaceTopics, 5);
  const recentUpdates = buildRecentUpdates(spaceTopics, 8);
  const staleCount = countTopicsByStatus(spaceTopics, "stale" satisfies TopicStatus);
  const catalogPages = indexPages ?? [];

  const featured = pickFeaturedTopics(index, spaceTopics, 3);
  const portals = groupCategoryPortals(
    activeCategory ? [activeCategory] : categories,
    activeCategory ? focusTopics : spaceTopics,
  );

  // 待并入：标签相关但还没进主题页来源的文档，按数量排序（右栏只展示前 3 个）。
  const mergeTopics = pickMergeTopics(index.topics);

  const emptyLibrary =
    index.topics.length === 0 &&
    index.pending.length === 0 &&
    index.draftTopics.length === 0 &&
    stats.unfiledCount === 0;

  return (
    <>
      <TaskAutoRefresh active={brief.state === "active"} />
      <KnowledgeShell
        sidebar={
          <KnowledgeSidebar
            header={
              <SpaceSwitcher
                spaces={spaceOptions}
                activeSpace={space}
                totalTopics={stats.topicCount}
              />
            }
            space={space}
            view={activeCategory || query.view === "all" ? "topics" : "home"}
            categories={categories}
            activeCategory={activeCategory?.key}
            indexTree={<WikiIndexTreeNav nav={indexNav} />}
            commonPages={commonPages}
            unfiledCount={stats.unfiledCount}
            badges={badges}
          />
        }
        rail={
          <WikiRail
            stats={stats}
            recentUpdates={recentUpdates}
            pending={index.pending}
            mergeTopics={mergeTopics}
            draftCount={stats.draftCount}
            staleCount={staleCount}
            indexPages={catalogPages}
            inFlightCompileTags={inFlightCompileTags}
          />
        }
      >
        <div className="space-y-5">
          {truncated &&
          (truncated.docs || truncated.syntheses || truncated.indexes || truncated.topicLinks) ? (
            <p className="rounded-lg border border-foreground/10 bg-muted/30 px-3 py-2 text-3xs leading-relaxed text-muted-foreground">
              索引统计基于最近 {WIKI_INDEX_LIMITS.docs} 篇文档 / {WIKI_INDEX_LIMITS.syntheses} 个主题页
              {truncated.topicLinks ? ` / ${WIKI_INDEX_LIMITS.links} 条主题双链` : ""}，
              <Link href="/docs/all" className="text-brand underline-offset-2 hover:underline">
                查看全部文档
              </Link>
              。
            </p>
          ) : null}
          {brief.state !== "empty" ? <WikiHero brief={brief} pending={[]} /> : null}

          {duplicateBriefCount > 0 ? <DedupBriefButton count={duplicateBriefCount} /> : null}

          {activeCategory ? (
            <TopicWall
              topics={focusTopics}
              title={`${activeCategory.name} · 主题`}
              hint="点开是浓缩结论；来源文档在主题页里逐条可追溯。"
            />
          ) : query.view === "all" ? (
            <TopicWall
              topics={spaceTopics}
              title="全部主题"
              hint="当前空间按更新时间倒序；分类门户在首页。"
            />
          ) : (
            <>
              <WikiFeaturedTopics topics={featured} space={space} />
              <WikiIndexDirectory nav={indexNav} />
              <WikiCategoryPortals portals={portals} space={space} />
              <WikiRecentUpdates updates={recentUpdates} />
            </>
          )}

          {index.draftTopics.length > 0 ? <DraftStrip drafts={index.draftTopics} /> : null}

          <UnfiledDisclosure docs={index.unfiled} total={stats.unfiledCount} />

          {emptyLibrary ? <EmptyState /> : null}
        </div>
      </KnowledgeShell>
    </>
  );
}

function DraftStrip({ drafts }: { drafts: TopicCard[] }) {
  const visible = drafts.slice(0, 4);
  return (
    <section className="rounded-xl border border-brand/20 bg-brand/[0.03] px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-medium text-foreground">待确认 {drafts.length}</h2>
          <p className="mt-0.5 text-3xs text-muted-foreground">
            AI 产出的主题草稿；签收转正后才会进入主题墙。
          </p>
        </div>
        <Link
          href="/today?view=all"
          className="text-2xs text-muted-foreground transition hover:text-foreground"
        >
          去任务台 →
        </Link>
      </div>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {visible.map((card) => (
          <li key={card.id}>
            <Link
              href={`/docs/${card.id}`}
              className="inline-flex max-w-64 items-center gap-1.5 rounded-lg border border-foreground/10 bg-card px-2 py-1 text-2xs text-foreground transition hover:border-brand/35"
            >
              <FileText className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{card.title}</span>
              <span className="shrink-0 text-3xs text-muted-foreground">
                {formatRelativeTime(card.updatedAt)}
              </span>
            </Link>
          </li>
        ))}
        {drafts.length > visible.length ? (
          <li className="self-center text-3xs text-muted-foreground">
            +{drafts.length - visible.length}
          </li>
        ) : null}
      </ul>
    </section>
  );
}

function EmptyState() {
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-foreground/15 px-4 py-3.5">
      <p className="flex items-center gap-2 text-xs leading-relaxed text-muted-foreground">
        <Sparkles className="size-4 shrink-0" aria-hidden />
        库里还没有主题页。先攒几篇同主题文档，Wiki 会把它们整理成浓缩主题页。
      </p>
      <Link
        href="/docs/all"
        className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90"
      >
        去全部文档 <ArrowRight className="size-3" />
      </Link>
    </section>
  );
}
