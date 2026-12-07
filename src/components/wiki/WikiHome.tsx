import Link from "next/link";
import { ArrowRight, FileText, Sparkles } from "lucide-react";

import { DedupBriefButton } from "@/components/tasks/DedupBriefButton";
import { TaskAutoRefresh } from "@/components/tasks/TaskAutoRefresh";
import { TopicWall } from "@/components/wiki/TopicWall";
import { UnfiledDisclosure } from "@/components/wiki/UnfiledDisclosure";
import { WikiCategoryChips, WikiCategoryNav } from "@/components/wiki/WikiCategoryNav";
import { WikiHero } from "@/components/wiki/WikiHero";
import { WikiRail } from "@/components/wiki/WikiRail";
import type { WikiBriefView, WikiCatalogPage } from "@/components/wiki/types";
import { formatRelativeTime } from "@/lib/format";
import type { TopicCard, TopicIndex } from "@/lib/wiki/topics";

/**
 * Wiki 首页主体（docs/知识视图布局优化方案.md §3.1）。
 *
 * 三栏骨架：左分类导航（≥1280）· 中「今日上下文 + 待编译 + 主题墙 + 折叠条」
 * · 右信息栏（重要主题/最近编译/工具/库状态）。同一批信息不再重复出现：
 * 统计收进右栏、分类只在左栏/筛选条、最近编译剔除重要主题。
 * 所有数字来自 RSC 传入的 TopicIndex，组件不造数据。
 */
export function WikiHome({
  index,
  brief,
  duplicateBriefCount,
  activeCategory,
  indexPages,
}: {
  index: TopicIndex;
  brief: WikiBriefView;
  duplicateBriefCount: number;
  activeCategory?: string;
  indexPages?: WikiCatalogPage[];
}) {
  const { stats } = index;
  const important = index.importantTopicIds
    .map((id) => index.topics.find((card) => card.id === id))
    .filter((card): card is TopicCard => Boolean(card))
    .slice(0, 3);
  const importantIds = new Set(important.map((card) => card.id));
  const category = activeCategory
    ? index.categories.find((item) => item.key === activeCategory)
    : undefined;
  const visibleTopics = category
    ? index.topics.filter((card) => card.categoryKey === category.key)
    : index.topics;
  const recent = index.topics.filter((card) => !importantIds.has(card.id)).slice(0, 3);
  const catalogPages = indexPages ?? [];
  const emptyLibrary =
    index.topics.length === 0 &&
    index.pending.length === 0 &&
    index.draftTopics.length === 0 &&
    stats.unfiledCount === 0;

  return (
    <main className="mx-auto w-full max-w-7xl px-4 pb-12 pt-4">
      <TaskAutoRefresh active={brief.state === "active"} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_270px] xl:grid-cols-[190px_minmax(0,1fr)_290px]">
        <WikiCategoryNav
          categories={index.categories}
          topicCount={index.topics.length}
          activeCategory={activeCategory}
          indexPages={catalogPages}
        />

        <div className="min-w-0 space-y-5">
          <WikiHero brief={brief} pending={index.pending} />

          {duplicateBriefCount > 0 ? <DedupBriefButton count={duplicateBriefCount} /> : null}

          <WikiCategoryChips
            categories={index.categories}
            topicCount={index.topics.length}
            activeCategory={activeCategory}
            indexPages={catalogPages}
            className="xl:hidden"
          />

          {visibleTopics.length > 0 ? (
            <TopicWall
              topics={visibleTopics}
              title={category ? `${category.name} · 主题` : "主题墙"}
              hint="点开是浓缩结论；来源文档在主题页里逐条可追溯。"
            />
          ) : category ? (
            <p className="rounded-xl border border-dashed border-foreground/15 px-4 py-3 text-xs text-muted-foreground">
              这个分类下还没有主题页。
            </p>
          ) : null}

          {index.draftTopics.length > 0 ? <DraftStrip drafts={index.draftTopics} /> : null}

          <UnfiledDisclosure docs={index.unfiled} total={stats.unfiledCount} />

          {emptyLibrary ? <EmptyState /> : null}
        </div>

        <WikiRail important={important} recent={recent} stats={stats} />
      </div>
    </main>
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
            编译产出的主题草稿；签收转正后才会进入主题墙。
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
        库里还没有主题页。先攒几篇同主题文档，Wiki 会把它们编译成浓缩主题。
      </p>
      <Link
        href="/docs"
        className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-2xs font-medium text-background transition hover:opacity-90"
      >
        去文档列表 <ArrowRight className="size-3" />
      </Link>
    </section>
  );
}
