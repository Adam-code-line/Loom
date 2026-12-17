import Link from "next/link";
import { ArrowRight, FileText, Sparkles } from "lucide-react";

import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { SectionSwitcher } from "@/components/knowledge/SectionSwitcher";
import { DedupBriefButton } from "@/components/tasks/DedupBriefButton";
import { TaskAutoRefresh } from "@/components/tasks/TaskAutoRefresh";
import { AdjudicationHintBand } from "@/components/wiki/AdjudicationEntry";
import { TopicWall } from "@/components/wiki/TopicWall";
import { WikiHero } from "@/components/wiki/WikiHero";
import { WikiIndexDirectory } from "@/components/wiki/WikiIndexDirectory";
import { WikiIndexTreeNav } from "@/components/wiki/WikiIndexTreeNav";
import { WikiSectionTabs } from "@/components/wiki/WikiSectionTabs";
import {
  WikiCategoryPortals,
  WikiFeaturedTopics,
} from "@/components/wiki/WikiHomeSections";
import { WikiRail } from "@/components/wiki/WikiRail";
import { WikiSinceLastVisitToast } from "@/components/wiki/WikiSinceLastVisit";
import {
  WikiSectionIntro,
  WikiSectionTiles,
  WikiTutorials,
  WikiUnplacedHint,
} from "@/components/wiki/WikiSectionPortal";
import { WikiUpdatePanel } from "@/components/wiki/WikiUpdatePanel";
import type { WikiBriefView, WikiCatalogPage } from "@/components/wiki/types";
import { formatRelativeTime } from "@/lib/format";
import type { WikiIndexNav } from "@/lib/wiki/index-nav";
import {
  buildRecentUpdates,
  categoriesInScope,
  countTopicsByStatus,
  findWikiSection,
  groupCategoryPortals,
  pickCommonPages,
  pickFeaturedTopics,
  pickMergeTopics,
  pickSectionTiles,
  pickSectionTutorials,
  SECTION_ALL_KEY,
  SECTION_UNPLACED_KEY,
  topicsInSection,
  updatesHref,
  type WikiQuery,
  type WikiSection,
} from "@/lib/wiki/navigation";
import { toRecentUpdateItem, topicStatusMapOf, type WikiSectionUpdates } from "@/lib/wiki/updates-view";
import type { KnowledgeBadges } from "@/lib/wiki/load";
import { WIKI_INDEX_LIMITS, type WikiIndexTruncated } from "@/lib/wiki/limits";
import type { TopicCard, TopicDocInput, TopicIndex, TopicStatus } from "@/lib/wiki/topics";
import type { WikiSinceLastVisit } from "@/lib/wiki/updates-pure";

/**
 * Wiki 首页主体（docs/04-知识区与Wiki/索引即分区方案.md §五）。
 *
 * 分区 Tab（宽屏）/ 分区下拉（窄屏）+ 常驻左栏 + 中栏
 * （分区门户 / 精选主题 / 统一更新面板 `WikiUpdatePanel`）+ 右栏（概况 / 待处理 / 维护）。
 * `?idx=` 是分区筛选，`?cat=` 是分区内分类筛选，`?view=all` 展示当前分区全部主题墙。
 *
 * 有根索引 = 分区门户（简介卡 / 瓦片组 / 教程行 / 精选 / 更新）；
 * 没有根索引 = 降级为原首页形态（知识目录 + 分类门户），新建库不会看到空门户。
 * 所有数字来自 RSC 传入的 TopicIndex 与索引树投影，组件只做纯派生。
 */
export function WikiHome({
  index,
  indexNav,
  sections,
  docs,
  brief,
  duplicateBriefCount,
  query,
  indexPages,
  badges,
  inFlightCompileTags = [],
  truncated,
  sectionUpdates,
  sinceLastVisit,
  trackWikiSeen = false,
  lastSeenAt = null,
  adjudicationSummary,
}: {
  index: TopicIndex;
  /** 统一索引树投影：左栏知识目录与中栏索引门户的主结构。 */
  indexNav: WikiIndexNav;
  /** 分区投影（全部 → 根索引子树 → 未归入索引），由页面与面包屑共用。 */
  sections: WikiSection[];
  /** 正式普通文档：教程行按「来源 + 教程标签」从这份读模型筛选（D2）。 */
  docs: TopicDocInput[];
  brief: WikiBriefView;
  duplicateBriefCount: number;
  query: WikiQuery;
  indexPages?: WikiCatalogPage[];
  badges: KnowledgeBadges;
  /** 在途 wiki_compile 的 tag：右栏按钮显示「处理中…」。 */
  inFlightCompileTags?: string[];
  /** 列表上限截断标记：为 true 时首页明确提示「仅统计最近 N 篇」。 */
  truncated?: WikiIndexTruncated;
  /** 当前分区三层更新流（F1）：无日志时整体降级回 updatedAt 排序。 */
  sectionUpdates?: WikiSectionUpdates;
  /** 「自你上次来」摘要数据（F1）：仅「全部」默认门户视图由页面按旧游标算出。 */
  sinceLastVisit?: WikiSinceLastVisit | null;
  /** 为 true 时挂载顶部「自你上次来」一次性弹层与游标推进（仅「全部」默认门户视图）。 */
  trackWikiSeen?: boolean;
  /** 进入本次页面前的旧游标（wikiSeenAt）；弹层据此区分首次访问 / 零更新的上次来过时间。 */
  lastSeenAt?: number | null;
  /** 待裁决入口提示（F2）：总数 + 扫描是否触顶；为 0 时不渲染。 */
  adjudicationSummary?: { total: number; scanTruncated: boolean };
}) {
  const { stats } = index;
  const section = findWikiSection(sections, query.section);
  const sectionTopics = topicsInSection(index.topics, section);
  const categories = categoriesInScope(index.categories, sectionTopics);
  const activeCategory = query.category
    ? categories.find((category) => category.key === query.category)
    : undefined;
  const focusTopics = activeCategory
    ? sectionTopics.filter((card) => card.categoryKey === activeCategory.key)
    : [];
  const commonPages = pickCommonPages(sectionTopics, 5);
  const statusByTopic = topicStatusMapOf(index.topics);
  const typedTopicUpdates = sectionUpdates
    ? sectionUpdates.topics.entries.map((entry) => toRecentUpdateItem(entry, statusByTopic))
    : [];
  const recentUpdates =
    typedTopicUpdates.length > 0 ? typedTopicUpdates : buildRecentUpdates(sectionTopics, 8);
  const staleCount = countTopicsByStatus(sectionTopics, "stale" satisfies TopicStatus);
  const updatePanelProps = {
    updates: recentUpdates,
    indexEntries: sectionUpdates?.index.entries ?? [],
    indexTotal: sectionUpdates?.index.total ?? 0,
    indexTruncated: sectionUpdates?.index.truncated ?? false,
    docUpdates: sectionUpdates?.docs.entries ?? [],
    docTotal: sectionUpdates?.docs.total ?? 0,
    docTruncated: sectionUpdates?.docs.truncated ?? false,
    docUpdatesHref: updatesHref({ section: section.key, level: "doc" }),
    allUpdatesHref: updatesHref({ section: section.key }),
    sinceLastVisit: trackWikiSeen ? (sinceLastVisit ?? null) : null,
    unfiledDocs: index.unfiled,
    unfiledTotal: stats.unfiledCount,
  };
  const catalogPages = indexPages ?? [];

  const hasRoots = indexNav.roots.length > 0;
  const sectionIndexPage = section.rootIndexId
    ? catalogPages.find((page) => page.id === section.rootIndexId)
    : undefined;
  // 特色条目在真实分区 / 未归入索引只取 1 张（门户主位），「全部」保留 3 张。
  const featured = pickFeaturedTopics(
    index,
    sectionTopics,
    section.key === SECTION_ALL_KEY ? 3 : 1,
  );
  const tiles = pickSectionTiles(section, sectionTopics);
  // 教程行只属于真实分区：「全部」的教程 = 全库教程，没有分区含义。
  const tutorials = section.rootIndexId ? pickSectionTutorials(docs, sectionTopics) : [];
  const portals = groupCategoryPortals(
    activeCategory ? [activeCategory] : categories,
    activeCategory ? focusTopics : sectionTopics,
  );

  // 待并入：标签相关但还没进主题页来源的文档，按数量排序（右栏只展示前 3 个）。
  const mergeTopics = pickMergeTopics(index.topics);

  const emptyLibrary =
    index.topics.length === 0 &&
    index.pending.length === 0 &&
    index.draftTopics.length === 0 &&
    stats.unfiledCount === 0;
  const emptySection = section.key !== SECTION_ALL_KEY && sectionTopics.length === 0;

  return (
    <>
      {trackWikiSeen ? (
        <WikiSinceLastVisitToast summary={sinceLastVisit ?? null} lastSeenAt={lastSeenAt} />
      ) : null}
      <TaskAutoRefresh active={brief.state === "active"} />
      <KnowledgeShell
        sidebar={
          <KnowledgeSidebar
            header={<SectionSwitcher sections={sections} activeKey={section.key} />}
            section={section.key}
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
            draftCoveredTags={index.draftCoveredTags}
            mergeTopics={mergeTopics}
            draftCount={stats.draftCount}
            staleCount={staleCount}
            indexPages={catalogPages}
            inFlightCompileTags={inFlightCompileTags}
            showRecentUpdates={false}
          />
        }
      >
        {/* 中栏至少撑到视口底部（再加 main 的 pb-12），页面从首屏起就有滚动条；
            更新面板折叠行展开/收起时页面高度变化不再触发滚动条出现/消失的抖动。 */}
        <div className="min-h-[calc(100dvh_-_var(--knowledge-sticky-top,73px))] space-y-5">
          <WikiSectionTabs sections={sections} activeKey={section.key} />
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
          {adjudicationSummary && adjudicationSummary.total > 0 ? (
            <AdjudicationHintBand
              total={adjudicationSummary.total}
              scanTruncated={adjudicationSummary.scanTruncated}
            />
          ) : null}
          {brief.state !== "empty" ? <WikiHero brief={brief} pending={[]} /> : null}

          {duplicateBriefCount > 0 ? <DedupBriefButton count={duplicateBriefCount} /> : null}

          {emptySection ? (
            <>
              {section.rootIndexId ? (
                <WikiSectionIntro
                  section={section}
                  lead={sectionIndexPage?.lead}
                  frozen={sectionIndexPage?.frozen ?? false}
                />
              ) : null}
              <p className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center text-xs text-muted-foreground">
                「{section.title}」分区还没有主题。把主题页放进这个索引后，目录、教程与更新流会在这里出现。
              </p>
            </>
          ) : activeCategory ? (
            <TopicWall
              topics={focusTopics}
              title={`${activeCategory.name} · 主题`}
              hint="点开是浓缩结论；来源文档在主题页里逐条可追溯。"
            />
          ) : query.view === "all" ? (
            <TopicWall
              topics={sectionTopics}
              title={section.key === SECTION_ALL_KEY ? "全部主题" : `${section.title} · 全部主题`}
              hint={
                section.key === SECTION_ALL_KEY
                  ? "按更新时间倒序；分类筛选在左栏。"
                  : "当前分区按更新时间倒序；分类筛选在左栏。"
              }
            />
          ) : hasRoots ? (
            <>
              {section.rootIndexId ? (
                <WikiSectionIntro
                  section={section}
                  lead={sectionIndexPage?.lead}
                  frozen={sectionIndexPage?.frozen ?? false}
                />
              ) : section.key === SECTION_UNPLACED_KEY ? (
                <WikiUnplacedHint count={section.topicCount} />
              ) : null}
              <WikiSectionTiles section={section} view={tiles} />
              <WikiTutorials tutorials={tutorials} />
              <WikiFeaturedTopics topics={featured} section={section.key} />
              <WikiUpdatePanel {...updatePanelProps} />
            </>
          ) : (
            <>
              <WikiFeaturedTopics topics={featured} section={section.key} />
              <WikiIndexDirectory nav={indexNav} />
              <WikiCategoryPortals portals={portals} section={section.key} />
              <WikiUpdatePanel {...updatePanelProps} />
            </>
          )}

          {index.draftTopics.length > 0 ? <DraftStrip drafts={index.draftTopics} /> : null}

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
