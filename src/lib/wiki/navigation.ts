/**
 * Wiki 主界面的导航派生（docs/04-知识区与Wiki/Wiki主界面重构方案.md §九）。
 *
 * 纯函数、无 IO：空间 Tab、空间内分类、常用页面、最近更新、分类门户、
 * URL 参数合法化全部从这里算，页面 RSC 只负责取数与装配。
 * 口径与 `topics.ts` 一致——分类 key 以 `folder:` 开头即一个知识空间，
 * 标签派生分类与未分类统一归入「其他」。
 */

import {
  UNCATEGORIZED_KEY,
  type TopicCard,
  type TopicCategory,
  type TopicIndex,
  type TopicStatus,
} from "./topics";

/** 虚拟空间：全部主题。不是真实目录，仅用于 Tab 与筛选。 */
export const ALL_SPACE_KEY = "all";
/** 虚拟空间：没有根目录归属的分类（标签派生 / 未分类）。 */
export const OTHER_SPACE_KEY = "other";

export interface WikiSpace {
  key: string;
  name: string;
  topicCount: number;
}

export interface WikiRecentUpdate {
  id: string;
  title: string;
  categoryKey: string;
  categoryName: string;
  status: TopicStatus;
  updatedAt: number;
}

export interface WikiPortal {
  category: TopicCategory;
  topics: TopicCard[];
}

export interface WikiQuery {
  /** 已合法化的空间 key。 */
  space: string;
  /** 已合法化的分类 key；缺省表示不筛分类。 */
  category?: string;
  /** portal = 门户首页；all = 当前空间全部主题墙。 */
  view: "portal" | "all";
  q?: string;
}

/** 分类 key → 空间 key：目录分类即空间，其余归「其他」。 */
export function spaceKeyForCategory(categoryKey: string): string {
  return categoryKey.startsWith("folder:") ? categoryKey : OTHER_SPACE_KEY;
}

/**
 * 空间列表：全部 → 有主题的根目录（按主题数降序）→ 其他（仅当有）。
 * 不新增实体，根目录信息已经编码在分类 key 里。
 */
export function buildSpaces(categories: TopicCategory[]): WikiSpace[] {
  let total = 0;
  let other = 0;
  const folders: WikiSpace[] = [];
  for (const category of categories) {
    total += category.docCount;
    if (category.key.startsWith("folder:")) {
      folders.push({ key: category.key, name: category.name, topicCount: category.docCount });
    } else {
      other += category.docCount;
    }
  }
  folders.sort((a, b) => b.topicCount - a.topicCount || a.name.localeCompare(b.name, "zh"));

  const spaces: WikiSpace[] = [{ key: ALL_SPACE_KEY, name: "全部", topicCount: total }];
  spaces.push(...folders);
  if (other > 0) spaces.push({ key: OTHER_SPACE_KEY, name: "其他", topicCount: other });
  return spaces;
}

/**
 * 空间选择器的选项：只含真实根目录空间。
 *
 * 「全部主题」是导航条目、「未归类」是折叠分组，都不再作为空间出现。
 * `buildSpaces` 仍保留「全部 / 其他」以兼容旧 URL 与既有测试；
 * 侧栏与面包屑改用本函数，避免把虚拟项摆进选择器。
 */
export function buildSpaceOptions(categories: TopicCategory[]): WikiSpace[] {
  return categories
    .filter((category) => category.key.startsWith("folder:"))
    .map((category) => ({ key: category.key, name: category.name, topicCount: category.docCount }))
    .sort((a, b) => b.topicCount - a.topicCount || a.name.localeCompare(b.name, "zh"));
}

/** 空间 key → 可读名称；未知空间（含「全部 / 其他」）返回 undefined。 */
export function spaceLabel(categories: TopicCategory[], spaceKey: string): string | undefined {
  return buildSpaceOptions(categories).find((space) => space.key === spaceKey)?.name;
}

/** 空间内的分类（「全部」= 全部分类）。 */
export function categoriesForSpace(
  categories: TopicCategory[],
  spaceKey: string,
): TopicCategory[] {
  if (spaceKey === ALL_SPACE_KEY) return categories;
  if (spaceKey === OTHER_SPACE_KEY) {
    return categories.filter((category) => !category.key.startsWith("folder:"));
  }
  return categories.filter((category) => category.key === spaceKey);
}

/** 空间内的主题（依赖分类 key 归属，不重复派生分类）。 */
export function topicsForSpace(
  topics: TopicCard[],
  categories: TopicCategory[],
  spaceKey: string,
): TopicCard[] {
  const keys = new Set(categoriesForSpace(categories, spaceKey).map((category) => category.key));
  return topics.filter((card) => keys.has(card.categoryKey));
}

/**
 * 常用页面：置顶优先，其次来源数，再按更新时间。
 * P1 不引入浏览统计——标题旁会标注「置顶与高引用」，不伪造浏览量。
 */
export function pickCommonPages(topics: TopicCard[], limit = 5): TopicCard[] {
  return [...topics]
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.sourceCount - a.sourceCount ||
        b.updatedAt - a.updatedAt ||
        a.id.localeCompare(b.id),
    )
    .slice(0, Math.max(0, limit));
}

/** 最近更新流：按更新时间倒序、按 id 去重、限量。 */
export function buildRecentUpdates(topics: TopicCard[], limit = 10): WikiRecentUpdate[] {
  const seen = new Set<string>();
  const updates: WikiRecentUpdate[] = [];
  const sorted = [...topics].sort(
    (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
  );
  for (const card of sorted) {
    if (seen.has(card.id)) continue;
    seen.add(card.id);
    updates.push({
      id: card.id,
      title: card.title,
      categoryKey: card.categoryKey,
      categoryName: card.categoryName,
      status: card.status,
      updatedAt: card.updatedAt,
    });
    if (updates.length >= Math.max(0, limit)) break;
  }
  return updates;
}

/** 分类门户：每个分类一张卡，卡内取该分类的置顶/高引用主题。 */
export function groupCategoryPortals(
  categories: TopicCategory[],
  topics: TopicCard[],
  perCategory = 3,
): WikiPortal[] {
  const byCategory = new Map<string, TopicCard[]>();
  for (const card of topics) {
    const list = byCategory.get(card.categoryKey);
    if (list) list.push(card);
    else byCategory.set(card.categoryKey, [card]);
  }
  return categories
    .map((category) => ({
      category,
      topics: pickCommonPages(byCategory.get(category.key) ?? [], perCategory),
    }))
    .filter((portal) => portal.category.docCount > 0);
}

/** 精选主题：重要主题优先，不足时用空间内高引用主题补齐。 */
export function pickFeaturedTopics(
  index: TopicIndex,
  spaceTopics: TopicCard[],
  limit = 3,
): TopicCard[] {
  const byId = new Map(spaceTopics.map((card) => [card.id, card]));
  const picked: TopicCard[] = [];
  const seen = new Set<string>();
  for (const id of index.importantTopicIds) {
    const card = byId.get(id);
    if (!card || seen.has(card.id)) continue;
    picked.push(card);
    seen.add(card.id);
    if (picked.length >= limit) return picked;
  }
  for (const card of pickCommonPages(spaceTopics, spaceTopics.length)) {
    if (seen.has(card.id)) continue;
    picked.push(card);
    seen.add(card.id);
    if (picked.length >= limit) break;
  }
  return picked;
}

/** 按状态计数（右栏「待处理」用）。 */
export function countTopicsByStatus(topics: TopicCard[], status: TopicStatus): number {
  return topics.filter((card) => card.status === status).length;
}

/**
 * 有待并入文档的主题（右栏「待并入」列表用）：
 * 按待并入篇数降序，同数按主题更新时间、id 稳定排序。
 */
export function pickMergeTopics(topics: TopicCard[], limit = 6): TopicCard[] {
  return topics
    .filter((card) => card.pendingMergeCount > 0)
    .sort(
      (a, b) =>
        b.pendingMergeCount - a.pendingMergeCount ||
        b.updatedAt - a.updatedAt ||
        a.id.localeCompare(b.id),
    )
    .slice(0, limit);
}

/** 首页右栏锚点：待处理（含待编译）与维护控制台。 */
export const WIKI_RAIL_PENDING_ANCHOR = "wiki-rail-pending";
export const WIKI_RAIL_MAINTENANCE_ANCHOR = "wiki-rail-maintenance";

/** 分类门户页地址：分类 key 原样编码进路径，可分享、可后退。 */
export function categoryHref(categoryKey: string): string {
  return `/docs/wiki/c/${encodeURIComponent(categoryKey)}`;
}

/** 待整理独立列表地址：只写非默认参数，保证可分享、可后退。 */
export function unfiledHref(params: { q?: string; page?: number } = {}): string {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (params.page && params.page > 1) search.set("page", String(params.page));
  const query = search.toString();
  return query ? `/docs/wiki/unfiled?${query}` : "/docs/wiki/unfiled";
}

/** 生成 Wiki 站内链接：只写非默认参数，保证可分享、可后退。 */
export function wikiHref(params: {
  space?: string;
  category?: string;
  view?: "portal" | "all";
  q?: string;
}): string {
  const search = new URLSearchParams();
  if (params.space && params.space !== ALL_SPACE_KEY) search.set("space", params.space);
  if (params.category) search.set("cat", params.category);
  if (params.view === "all") search.set("view", "all");
  if (params.q) search.set("q", params.q);
  const query = search.toString();
  return query ? `/docs/wiki?${query}` : "/docs/wiki";
}

/**
 * URL 参数合法化：非法 space/cat/view 一律回落，不抛错、不 404。
 * 旧链接 `?cat=` 仍然可用，并自动落到该分类所属的空间。
 */
export function parseWikiQuery(
  raw: { space?: string; cat?: string; q?: string; view?: string },
  categories: TopicCategory[],
): WikiQuery {
  const spaces = new Set(buildSpaces(categories).map((space) => space.key));
  const categoryKeys = new Set(categories.map((category) => category.key));

  const category = raw.cat && categoryKeys.has(raw.cat) ? raw.cat : undefined;
  const requestedSpace = raw.space ?? "";
  const space = spaces.has(requestedSpace)
    ? requestedSpace
    : category
      ? spaceKeyForCategory(category)
      : ALL_SPACE_KEY;

  const q = (raw.q ?? "").trim();
  return {
    space,
    category,
    view: raw.view === "all" ? "all" : "portal",
    ...(q ? { q } : {}),
  };
}

/** 未分类聚合（供「其他」空间的说明文案使用）。 */
export function hasUncategorized(categories: TopicCategory[]): boolean {
  return categories.some((category) => category.key === UNCATEGORIZED_KEY);
}
