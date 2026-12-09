import { notFound, redirect } from "next/navigation";

import { ActivityBell } from "@/components/docs/ActivityBell";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { WikiCategoryPortal, WikiCategoryRail } from "@/components/wiki/WikiCategoryPortal";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { IndexRebuildButton } from "@/components/wiki/IndexRebuildButton";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { WikiSpaceTabs } from "@/components/wiki/WikiSpaceTabs";
import { sessionUser } from "@/lib/session";
import {
  buildRecentUpdates,
  buildSpaces,
  categoriesForSpace,
  categoryHref,
  pickCommonPages,
  spaceKeyForCategory,
  topicsForSpace,
} from "@/lib/wiki/navigation";
import { loadTopicIndex } from "@/lib/wiki/load";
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
  const user = await sessionUser();
  if (!user) {
    const { key } = await params;
    redirect(`/login?next=${encodeURIComponent(`/docs/wiki/c/${key}`)}`);
  }

  const { key } = await params;
  const { status: rawStatus } = await searchParams;
  const bundle = await loadTopicIndex(user.id);
  const index = bundle.index;
  const category = index.categories.find((item) => item.key === key);
  if (!category) notFound();

  const space = spaceKeyForCategory(category.key);
  const spaces = buildSpaces(index.categories);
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
      <AppHeader
        title="知识库"
        titleExtra={
          <span className="shrink-0 text-xs text-muted-foreground">
            {category.name} · {categoryTopics.length} 个主题
          </span>
        }
        maxWidth="max-w-[1440px]"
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
        spaceTabs={<WikiSpaceTabs spaces={spaces} activeSpace={space} />}
        sidebar={
          <KnowledgeSidebar
            space={space}
            view="topics"
            categories={spaceCategories}
            activeCategory={category.key}
            commonPages={commonPages}
            indexPages={indexPages}
            pendingCount={index.pending.length}
            unfiledCount={index.stats.unfiledCount}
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
