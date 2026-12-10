import { notFound, redirect } from "next/navigation";

import { ActivityBell } from "@/components/docs/ActivityBell";
import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { SpaceSwitcher } from "@/components/knowledge/SpaceSwitcher";
import { AppShell } from "@/components/layout/AppShell";
import { WikiCategoryPortal, WikiCategoryRail } from "@/components/wiki/WikiCategoryPortal";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { IndexRebuildButton } from "@/components/wiki/IndexRebuildButton";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { sessionUser } from "@/lib/session";
import {
  buildRecentUpdates,
  buildSpaceOptions,
  categoriesForSpace,
  categoryHref,
  pickCommonPages,
  spaceKeyForCategory,
  topicsForSpace,
} from "@/lib/wiki/navigation";
import { loadKnowledgeBadges, loadTopicIndex } from "@/lib/wiki/load";
import { decodeRouteSegment } from "@/lib/wiki/route-param";
import type { TopicStatus } from "@/lib/wiki/topics";

/**
 * 分类门户 /docs/wiki/c/<categoryKey>（docs/Wiki主界面重构方案.md §6.5）。
 *
 * 分类 key 直接进路径（`folder:<id>` / `tag:<name>`），可分享、可后退。
 * 空分类、非法状态筛选都给稳定空态，不 404 合法分类。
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
  searchParams: Promise<{ status?: string }>;
}) {
  const { key: rawKey } = await params;
  // Next 15 会把动态段二次编码后传入（`tag:前端` → `tag%3A%E5%89%8D%E7%AB%AF`），
  // 这里统一解码一次，登录回跳也用解码值重新编码，避免二次编码。
  const key = decodeRouteSegment(rawKey);
  const user = await sessionUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(`/docs/wiki/c/${encodeURIComponent(key)}`)}`);
  }

  const { status: rawStatus } = await searchParams;
  const [bundle, badges] = await Promise.all([
    loadTopicIndex(user.id),
    loadKnowledgeBadges(user.id),
  ]);
  const index = bundle.index;
  const category = index.categories.find((item) => item.key === key);
  if (!category) notFound();

  const space = spaceKeyForCategory(category.key);
  const spaceOptions = buildSpaceOptions(index.categories);
  const currentSpace = spaceOptions.find((item) => item.key === space)?.name;
  const spaceCategories = categoriesForSpace(index.categories, space);
  const spaceTopics = topicsForSpace(index.topics, index.categories, space);
  const categoryTopics = spaceTopics.filter((card) => card.categoryKey === category.key);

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
  const commonPages = pickCommonPages(spaceTopics, 5);
  const recentUpdates = buildRecentUpdates(categoryTopics, 6);
  const siblings = spaceCategories.filter((item) => item.key !== category.key);
  const indexPages = bundle.indexes.map((page) => ({ id: page.id, title: page.title }));

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[
          { label: "知识库", href: "/docs/wiki" },
          ...(currentSpace ? [{ label: currentSpace }] : []),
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
            <IndexRebuildButton />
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
                activeSpace={space}
                totalTopics={index.stats.topicCount}
              />
            }
            space={space}
            view="topics"
            categories={spaceCategories}
            activeCategory={category.key}
            commonPages={commonPages}
            pendingCount={index.pending.length}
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
          />
        }
      >
        <WikiCategoryPortal
          category={category}
          topics={visibleTopics}
          totalCount={categoryTopics.length}
          sourceCount={sourceCount}
          latestUpdatedAt={latestUpdatedAt}
          status={status}
          baseHref={categoryHref(category.key)}
          statusCounts={statusCounts}
        />
      </KnowledgeShell>
    </AppShell>
  );
}
