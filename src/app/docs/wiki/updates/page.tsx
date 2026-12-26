import Link from "next/link";
import { Clock } from "lucide-react";

import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { SectionSwitcher } from "@/components/knowledge/SectionSwitcher";
import { AppShell } from "@/components/layout/AppShell";
import { CategoryMark } from "@/components/wiki/CategoryMark";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { WikiRail } from "@/components/wiki/WikiRail";
import { WikiSectionTabs } from "@/components/wiki/WikiSectionTabs";
import { WikiUpdateEntryRow } from "@/components/wiki/WikiUpdateParts";
import { formatRelativeTime } from "@/lib/format";
import { redirectToLogin, sessionUser } from "@/lib/session";
import {
  buildIndexSections,
  buildRecentUpdates,
  categoriesInScope,
  findWikiSection,
  parseWikiQuery,
  pickCommonPages,
  pickMergeTopics,
  SECTION_ALL_KEY,
  topicsInSection,
  updatesHref,
} from "@/lib/wiki/navigation";
import { buildWikiIndexNav } from "@/lib/wiki/index-nav";
import { loadKnowledgeBadges } from "@/lib/wiki/load";
import { loadTopicIndexView } from "@/lib/today/wiki-home";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";
import { WIKI_INDEX_LIMITS } from "@/lib/wiki/limits";
import { logWikiQueryFallback } from "@/lib/wiki/query-observe";
import {
  WIKI_UPDATE_LEVELS,
  WIKI_UPDATE_LEVEL_LABELS,
  dayKeyOf,
  isWikiUpdateLevel,
  parseDayKey,
  type WikiUpdateLevel,
} from "@/lib/wiki/updates-pure";
import {
  listWikiUpdates,
  loadWikiSectionUpdates,
  WIKI_UPDATE_SCAN_CAP,
} from "@/lib/wiki/updates";
import {
  selectUpdateFeed,
  toRecentUpdateItem,
  topicStatusMapOf,
} from "@/lib/wiki/updates-view";
import { cn } from "@/lib/utils";

/**
 * 全部更新 /docs/wiki/updates（docs/04-知识区与Wiki/索引即分区方案.md +
 * 第二大脑能力补全方案 F1）：时间维度的完整更新视图，按分区 / 分类 / 层级收窄。
 *
 * 数据来自知识回流更新流读模型（WikiUpdate + WikiIndexChange 审计 + 当前树）；
 * 更新日志为空（老数据）时自动降级回原 updatedAt 排序列表，不假装有类型。
 */
export const dynamic = "force-dynamic";

const UPDATE_LIMIT = 100;

/** 时间筛选条展示最近几天（与首页 7 日柱状图同窗口）。 */
const DAY_FILTER_COUNT = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export default async function WikiUpdatesPage({
  searchParams,
}: {
  searchParams: Promise<{
    idx?: string;
    space?: string;
    cat?: string;
    level?: string;
    day?: string;
  }>;
}) {
  const params = await searchParams;
  const user = await sessionUser();
  if (!user) return redirectToLogin("/docs/wiki/updates");

  const [bundle, badges, navigation] = await Promise.all([
    loadTopicIndexView(user.id),
    loadKnowledgeBadges(user.id),
    loadWikiIndexTree(user.id),
  ]);
  const index = bundle.index;
  const indexNav = buildWikiIndexNav(navigation);
  const sections = buildIndexSections(indexNav, index.topics);
  const query = parseWikiQuery(params, sections, index.categories);
  logWikiQueryFallback("updates", query);
  const section = findWikiSection(sections, query.section);
  const sectionTopics = topicsInSection(index.topics, section);
  const categories = categoriesInScope(index.categories, sectionTopics);
  const activeCategory = query.category
    ? categories.find((category) => category.key === query.category)
    : undefined;
  const scopedTopics = activeCategory
    ? sectionTopics.filter((card) => card.categoryKey === activeCategory.key)
    : sectionTopics;
  const level = isWikiUpdateLevel(params.level) ? params.level : undefined;
  const day = parseDayKey(params.day);
  const dayChips = buildDayChips(day?.key ?? null);
  const context = { navigation, topics: index.topics };

  const [sectionUpdates, railFeed] = await Promise.all([
    loadWikiSectionUpdates(user.id, {
      sectionKey: section.key,
      categoryKey: activeCategory?.key,
      day: day?.key,
      context,
      limits: { index: UPDATE_LIMIT, topics: UPDATE_LIMIT, docs: UPDATE_LIMIT },
    }),
    listWikiUpdates(user.id, { sectionKey: section.key, level: "topic", limit: 8, context }),
  ]);
  const selected = selectUpdateFeed(sectionUpdates, { level, limit: UPDATE_LIMIT });
  const levelCounts: Record<WikiUpdateLevel, number> = {
    index: sectionUpdates.index.total,
    topic: sectionUpdates.topics.total,
    doc: sectionUpdates.docs.total,
  };
  const totalAll = levelCounts.index + levelCounts.topic + levelCounts.doc;
  // 更新日志为空（老数据 / 迁移前）时降级回原 updatedAt 排序列表；
  // 按日期筛选时不用降级（否则「这一天没有更新」会被显示成全量旧列表）。
  const legacyMode = !level && !day && totalAll === 0;
  const legacyUpdates = legacyMode ? buildRecentUpdates(scopedTopics, UPDATE_LIMIT) : [];
  const statusByTopic = topicStatusMapOf(index.topics);
  const railTyped = railFeed.entries.map((entry) => toRecentUpdateItem(entry, statusByTopic));
  const recentForRail = railTyped.length > 0 ? railTyped : buildRecentUpdates(sectionTopics, 8);
  const indexPages = bundle.indexPages;
  const countLabel = legacyMode
    ? legacyUpdates.length >= UPDATE_LIMIT
      ? `最近 ${UPDATE_LIMIT} 条`
      : `${legacyUpdates.length} 条`
    : selected.truncated
      ? `最近 ${selected.entries.length} 条（${sectionUpdates.scanTruncated ? "至少" : "共"} ${selected.matched} 条）`
      : `${selected.entries.length} 条`;
  const metaLabel = day ? `${dayLabelOf(day.key)} · ${countLabel}` : countLabel;

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[
          { label: "知识库", href: "/docs/wiki" },
          ...(section.key !== SECTION_ALL_KEY ? [{ label: section.title }] : []),
          { label: "最近更改" },
        ]}
        meta={<span className="shrink-0 text-xs text-muted-foreground">{metaLabel}</span>}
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
            view="updates"
            categories={categories}
            activeCategory={activeCategory?.key}
            commonPages={pickCommonPages(sectionTopics, 5)}
            unfiledCount={index.stats.unfiledCount}
            badges={badges}
          />
        }
        rail={
          <WikiRail
            stats={index.stats}
            recentUpdates={recentForRail}
            pending={index.pending}
            draftCoveredTags={index.draftCoveredTags}
            mergeTopics={pickMergeTopics(index.topics)}
            draftCount={index.stats.draftCount}
            staleCount={sectionTopics.filter((card) => card.status === "stale").length}
            indexPages={indexPages}
            inFlightCompileTags={bundle.inFlightCompileTags ?? []}
          />
        }
      >
        <div className="space-y-4">
          <WikiSectionTabs sections={sections} activeKey={section.key} />
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 print:hidden">
            <ScopeChip
              href={updatesHref({ section: section.key, level, day: day?.key })}
              label="全部"
              count={sectionTopics.length}
              active={!activeCategory}
            />
            {categories.map((category) => (
              <ScopeChip
                key={category.key}
                href={updatesHref({
                  section: section.key,
                  category: category.key,
                  level,
                  day: day?.key,
                })}
                label={category.name}
                count={category.docCount}
                active={activeCategory?.key === category.key}
              />
            ))}
          </div>
          <div className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-1 print:hidden">
            <span className="shrink-0 pl-1 text-3xs text-muted-foreground">时间</span>
            <ScopeChip
              href={updatesHref({ section: section.key, category: activeCategory?.key, level })}
              label="全部时间"
              active={!day}
            />
            {dayChips.map((chip) => (
              <ScopeChip
                key={chip.key}
                href={updatesHref({
                  section: section.key,
                  category: activeCategory?.key,
                  level,
                  day: chip.key,
                })}
                label={chip.label}
                active={day?.key === chip.key}
              />
            ))}
          </div>
          {!legacyMode ? (
            <div className="-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-1 print:hidden">
              <span className="shrink-0 pl-1 text-3xs text-muted-foreground">层级</span>
              <ScopeChip
                href={updatesHref({ section: section.key, category: activeCategory?.key, day: day?.key })}
                label="全部层级"
                count={totalAll}
                active={!level}
              />
              {WIKI_UPDATE_LEVELS.map((item) => (
                <ScopeChip
                  key={item}
                  href={updatesHref({
                    section: section.key,
                    category: activeCategory?.key,
                    level: item,
                    day: day?.key,
                  })}
                  label={WIKI_UPDATE_LEVEL_LABELS[item]}
                  count={levelCounts[item]}
                  active={level === item}
                />
              ))}
            </div>
          ) : null}

          {bundle.truncated.syntheses ? (
            <p className="text-3xs leading-relaxed text-amber-700 dark:text-amber-300">
              主题已超过 {WIKI_INDEX_LIMITS.syntheses} 个，最近更改只基于最近加载的主题，
              更早的更新可能不在列表中。
            </p>
          ) : null}
          {sectionUpdates.scanTruncated ? (
            <p className="text-3xs leading-relaxed text-amber-700 dark:text-amber-300">
              更新记录超过单次扫描上限，只统计了最近 {WIKI_UPDATE_SCAN_CAP} 条，
              更早的更新未全部计入。
            </p>
          ) : null}

          {legacyMode ? (
            legacyUpdates.length === 0 ? (
              <p className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center text-xs text-muted-foreground">
                这个范围内还没有主题更新。
              </p>
            ) : (
              <ol className="space-y-0.5">
                {legacyUpdates.map((update) => (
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
                      {update.status ? <StatusDot status={update.status} /> : null}
                    </Link>
                  </li>
                ))}
              </ol>
            )
          ) : selected.entries.length === 0 ? (
            <p className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center text-xs text-muted-foreground">
              {day ? `${dayLabelOf(day.key)}` : "这个范围内"}还没有
              {level ? `${WIKI_UPDATE_LEVEL_LABELS[level]}级` : ""}更新。
              {level ? (
                <Link
                  href={updatesHref({
                    section: section.key,
                    category: activeCategory?.key,
                    day: day?.key,
                  })}
                  className="ml-1 text-brand underline-offset-2 hover:underline"
                >
                  查看全部层级
                </Link>
              ) : day ? (
                <Link
                  href={updatesHref({ section: section.key, category: activeCategory?.key, level })}
                  className="ml-1 text-brand underline-offset-2 hover:underline"
                >
                  查看全部时间
                </Link>
              ) : null}
            </p>
          ) : (
            <ol className="space-y-0.5">
              {selected.entries.map((entry) => (
                <li key={entry.id}>
                  <WikiUpdateEntryRow entry={entry} status={statusByTopic.get(entry.documentId)} />
                </li>
              ))}
            </ol>
          )}
        </div>
      </KnowledgeShell>
    </AppShell>
  );
}

function ScopeChip({
  href,
  label,
  count,
  active,
}: {
  href: string;
  label: string;
  count?: number;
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
      {typeof count === "number" ? (
        <span className="tabular-nums opacity-60">{count}</span>
      ) : null}
    </Link>
  );
}

/** 时间筛选条：最近 7 天（今天 / 昨天 / MM-DD）；选中日期不在窗口时补一枚。 */
function buildDayChips(activeKey: string | null): Array<{ key: string; label: string }> {
  const now = Date.now();
  const chips = Array.from({ length: DAY_FILTER_COUNT }, (_, offset) => {
    const key = dayKeyOf(now - offset * DAY_MS);
    return { key, label: dayLabelOf(key) };
  });
  if (activeKey && !chips.some((chip) => chip.key === activeKey)) {
    chips.push({ key: activeKey, label: dayLabelOf(activeKey) });
  }
  return chips;
}

/** 日期 key → 展示文案（今天 / 昨天 / YYYY-MM-DD）。 */
function dayLabelOf(key: string): string {
  const now = Date.now();
  if (key === dayKeyOf(now)) return "今天";
  if (key === dayKeyOf(now - DAY_MS)) return "昨天";
  return key;
}
