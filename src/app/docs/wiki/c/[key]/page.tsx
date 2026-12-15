import { notFound, redirect } from "next/navigation";

import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { SectionSwitcher } from "@/components/knowledge/SectionSwitcher";
import { AppShell } from "@/components/layout/AppShell";
import { WikiCategoryPortal, WikiCategoryRail } from "@/components/wiki/WikiCategoryPortal";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { WikiSectionTabs } from "@/components/wiki/WikiSectionTabs";
import { sessionUser } from "@/lib/session";
import {
  buildIndexSections,
  buildRecentUpdates,
  categoriesInScope,
  findWikiSection,
  parseWikiQuery,
  pickCommonPages,
  SECTION_ALL_KEY,
  topicsInSection,
} from "@/lib/wiki/navigation";
import { buildWikiIndexNav } from "@/lib/wiki/index-nav";
import { loadKnowledgeBadges, loadTopicIndex } from "@/lib/wiki/load";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";
import { logWikiQueryFallback } from "@/lib/wiki/query-observe";
import { decodeRouteSegment } from "@/lib/wiki/route-param";
import { listWikiUpdates } from "@/lib/wiki/updates";
import { toRecentUpdateItem, topicStatusMapOf } from "@/lib/wiki/updates-view";
import type { TopicStatus } from "@/lib/wiki/topics";

/**
 * 分类门户 /docs/wiki/c/<categoryKey>（docs/04-知识区与Wiki/索引即分区方案.md）。
 *
 * 分类 key 直接进路径（`folder:<id>` / `tag:<name>`），可分享、可后退。
 * `?idx=` 把范围收窄到某个分区；空分类、非法状态筛选都给稳定空态，不 404 合法分类。
 */
export const dynamic = "force-dynamic";

const VALID_STATUS = new Set<TopicStatus>(["ok", "partial", "stale", "broken", "empty"]);
/** 状态筛选的顺序：先提示问题的，再提示完成的。 */
const STATUS_ORDER: TopicStatus[] = ["stale", "empty", "broken", "partial"];

export default async function WikiCategoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ status?: string; idx?: string; space?: string }>;
}) {
  const { key: rawKey } = await params;
  // Next 15 会把动态段二次编码后传入（`tag:前端` → `tag%3A%E5%89%8D%E7%AB%AF`），
  // 这里统一解码一次，登录回跳也用解码值重新编码，避免二次编码。
  const key = decodeRouteSegment(rawKey);
  const user = await sessionUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(`/docs/wiki/c/${encodeURIComponent(key)}`)}`);
  }

  const search = await searchParams;
  const [bundle, badges, navigation] = await Promise.all([
    loadTopicIndex(user.id),
    loadKnowledgeBadges(user.id),
    loadWikiIndexTree(user.id),
  ]);
  const index = bundle.index;
  const indexNav = buildWikiIndexNav(navigation);
  const sections = buildIndexSections(indexNav, index.topics);
  const query = parseWikiQuery(search, sections, index.categories);
  logWikiQueryFallback("category", query);
  const section = findWikiSection(sections, query.section);

  const category = index.categories.find((item) => item.key === key);
  if (!category) notFound();

  const sectionTopics = topicsInSection(index.topics, section);
  const categories = categoriesInScope(index.categories, sectionTopics);
  const categoryTopics = sectionTopics.filter((card) => card.categoryKey === category.key);

  const rawStatus = search.status;
  const status =
    rawStatus && VALID_STATUS.has(rawStatus as TopicStatus)
      ? (rawStatus as TopicStatus)
      : undefined;
  const visibleTopics = status
    ? categoryTopics.filter((card) => card.status === status)
    : categoryTopics;

  const statusCounts = STATUS_ORDER.map((key) => ({
    key,
    count: categoryTopics.filter((card) => card.status === key).length,
  })).filter((item) => item.count > 0);

  const sourceCount = new Set(categoryTopics.flatMap((card) => card.sourceDocIds)).size;
  const latestUpdatedAt = categoryTopics.length
    ? Math.max(...categoryTopics.map((card) => card.updatedAt))
    : null;
  const commonPages = pickCommonPages(sectionTopics, 5);
  const statusByTopic = topicStatusMapOf(index.topics);
  const categoryFeed = await listWikiUpdates(user.id, {
    sectionKey: section.key,
    categoryKey: category.key,
    level: "topic",
    limit: 6,
    context: { navigation, topics: index.topics },
  });
  const typedUpdates = categoryFeed.entries.map((entry) =>
    toRecentUpdateItem(entry, statusByTopic),
  );
  const recentUpdates = typedUpdates.length > 0 ? typedUpdates : buildRecentUpdates(categoryTopics, 6);
  const siblings = categories.filter((item) => item.key !== category.key);
  const indexPages = bundle.indexPages;

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[
          { label: "知识库", href: "/docs/wiki" },
          ...(section.key !== SECTION_ALL_KEY ? [{ label: section.title }] : []),
          { label: category.name },
        ]}
        meta={
          <span className="shrink-0 text-xs text-muted-foreground">
            {categoryTopics.length} 个主题
          </span>
        }
        actions={
          <>
            <WikiImportButton />
            <WikiClipButton />
          </>
        }
      />
      <KnowledgeShell
        sidebar={
          <KnowledgeSidebar
            header={<SectionSwitcher sections={sections} activeKey={section.key} />}
            section={section.key}
            view="topics"
            categories={categories}
            activeCategory={category.key}
            commonPages={commonPages}
            unfiledCount={index.stats.unfiledCount}
            badges={badges}
          />
        }
        rail={
          <WikiCategoryRail
            category={category}
            siblings={siblings}
            recentUpdates={recentUpdates}
            indexPages={indexPages}
            sourceCount={sourceCount}
            totalCount={categoryTopics.length}
            latestUpdatedAt={latestUpdatedAt}
            section={section.key}
          />
        }
      >
        <div className="space-y-4">
          <WikiSectionTabs sections={sections} activeKey={section.key} />
          <WikiCategoryPortal
            category={category}
            topics={visibleTopics}
            totalCount={categoryTopics.length}
            sourceCount={sourceCount}
            latestUpdatedAt={latestUpdatedAt}
            status={status}
            section={section.key}
            statusCounts={statusCounts}
          />
        </div>
      </KnowledgeShell>
    </AppShell>
  );
}
