/**
 * Wiki 主界面的导航派生（docs/04-知识区与Wiki/索引即分区方案.md §四）。
 *
 * 纯函数、无 IO：分区投影、分区内分类、常用页面、最近更新、分类门户、
 * URL 参数合法化全部从这里算，页面 RSC 只负责取数与装配。
 *
 * 「分区」= 统一索引树里一个根索引的子树（`buildIndexSections`）；
 * 「全部」与「未归入索引」是仅用于导航的虚拟分区，不落库。
 * 空间（Space）已退役：分类退为分区内的筛选维度，不再承担导航。
 */

import type { WikiIndexNav, WikiNavIndex, WikiNavTopic } from "./index-nav";
import {
  documentTopicTags,
  type TopicCard,
  type TopicCategory,
  type TopicDocInput,
  type TopicImageCover,
  type TopicIndex,
  type TopicStatus,
} from "./topics";
import type { WikiUpdateLevel } from "./updates-pure";

/** 虚拟分区：全部主题（不筛子树）。 */
export const SECTION_ALL_KEY = "all";
/** 虚拟分区：没有归入任何索引的正式主题。 */
export const SECTION_UNPLACED_KEY = "unplaced";

/** 分区瓦片：子索引或直属主题（P2 门户用；无封面时退回首字圆标）。 */
export interface WikiSectionTile {
  kind: "index" | "topic";
  id: string;
  title: string;
  /** 索引 = 子树主题数；主题 = 来源文档数。 */
  count: number;
  /** 封面（索引 = 子树最新有描述附图；主题 = 自身来源封面）；null = 无图不占位。 */
  imageCover: TopicImageCover | null;
}

export interface WikiSection {
  /** 根索引文档 id，或 `SECTION_ALL_KEY` / `SECTION_UNPLACED_KEY`。 */
  key: string;
  title: string;
  /** 子树主题总数：来自索引树的真实计数，不受列表上限影响。 */
  topicCount: number;
  /** 子树主题的来源文档去重数（基于已加载主题页计算）。 */
  docCount: number;
  /** 子树主题 id 集合：用于筛选已加载的主题列表。 */
  topicIds: ReadonlySet<string>;
  /** 子树索引文档 id 集合（含根）：搜索结果按分区收窄索引页时用。 */
  indexIds: ReadonlySet<string>;
  /** 直属子节点：子索引在前，主题其后。 */
  children: WikiSectionTile[];
  /** 真实分区的根索引文档 id（P2 简介卡 / 打开索引页用）。 */
  rootIndexId?: string;
}

export interface WikiRecentUpdate {
  id: string;
  title: string;
  categoryKey: string;
  categoryName: string;
  /** 主题状态点；更新流条目指向已删除 / 非主题对象时缺省（不显示状态点）。 */
  status?: TopicStatus;
  updatedAt: number;
  /** 更新流（F1）：目标文档 id（条目 key 与文档 id 不同）；缺省用 id。 */
  documentId?: string;
  /** 更新流（F1）：更新类型标签（如「编译更新」）；旧 updatedAt 降级行缺省。 */
  kindLabel?: string;
  /** 更新流（F1）：要点摘要（如「结论、依据 有改动」）。 */
  summary?: string;
  /** 更新流（F1）：false = 目标已删除 / 不可见，不渲染链接。 */
  available?: boolean;
}

export interface WikiPortal {
  category: TopicCategory;
  topics: TopicCard[];
}

export interface WikiQuery {
  /** 已合法化的分区 key：根索引文档 id / `all` / `unplaced`。 */
  section: string;
  /** 已合法化的分类 key；缺省表示不筛分类。 */
  category?: string;
  /** portal = 分区门户；all = 当前分区全部主题墙。 */
  view: "portal" | "all";
  q?: string;
  /** 旧 `?space=` 原值：非空表示旧链接被降级（D7，由装配层打 wiki.query 事件）。 */
  legacySpace?: string;
}

function topicTile(topic: WikiNavTopic): WikiSectionTile {
  return { kind: "topic", id: topic.id, title: topic.title, count: topic.sourceCount, imageCover: null };
}

function collectTopicIds(node: WikiNavIndex, into: Set<string>): void {
  for (const child of node.children) {
    if (child.kind === "index") collectTopicIds(child, into);
    else into.add(child.id);
  }
}

function collectIndexIds(node: WikiNavIndex, into: Set<string>): void {
  into.add(node.id);
  for (const child of node.children) {
    if (child.kind === "index") collectIndexIds(child, into);
  }
}

function countSourceDocs(topics: Iterable<TopicCard>): number {
  const docs = new Set<string>();
  for (const card of topics) for (const id of card.sourceDocIds) docs.add(id);
  return docs.size;
}

function countSectionDocs(ids: ReadonlySet<string>, byId: Map<string, TopicCard>): number {
  return countSourceDocs(
    [...ids].flatMap((id) => {
      const card = byId.get(id);
      return card ? [card] : [];
    }),
  );
}

/**
 * 分区投影：全部 → 各根索引子树（树内顺序）→ 未归入索引（仅当有）。
 *
 * 只读索引树与已加载主题页，不额外查库；没有根索引时只返回「全部」，
 * 调用方据此隐藏分区控件，退回现有首页形态。
 */
export function buildIndexSections(nav: WikiIndexNav, topics: TopicCard[]): WikiSection[] {
  const byId = new Map(topics.map((card) => [card.id, card]));
  const allIndexIds = new Set<string>();
  for (const root of nav.roots) collectIndexIds(root, allIndexIds);

  const sections: WikiSection[] = [
    {
      key: SECTION_ALL_KEY,
      title: "全部",
      topicCount: nav.topicCount,
      docCount: countSourceDocs(topics),
      topicIds: new Set(topics.map((card) => card.id)),
      indexIds: allIndexIds,
      children: nav.roots.map((root) => ({
        kind: "index" as const,
        id: root.id,
        title: root.title,
        count: root.topicCount,
        imageCover: null,
      })),
    },
  ];

  for (const root of nav.roots) {
    const topicIds = new Set<string>();
    collectTopicIds(root, topicIds);
    const indexIds = new Set<string>();
    collectIndexIds(root, indexIds);
    sections.push({
      key: root.id,
      title: root.title,
      topicCount: root.topicCount,
      docCount: countSectionDocs(topicIds, byId),
      topicIds,
      indexIds,
      children: root.children.map((child) =>
        child.kind === "index"
          ? {
              kind: "index" as const,
              id: child.id,
              title: child.title,
              count: child.topicCount,
              imageCover: null,
            }
          : topicTile(child),
      ),
      rootIndexId: root.id,
    });
  }

  if (nav.unplacedTopics.length > 0) {
    const topicIds = new Set(nav.unplacedTopics.map((topic) => topic.id));
    sections.push({
      key: SECTION_UNPLACED_KEY,
      title: "未归入索引",
      topicCount: nav.unplacedTopics.length,
      docCount: countSectionDocs(topicIds, byId),
      topicIds,
      indexIds: new Set<string>(),
      children: nav.unplacedTopics.map(topicTile),
    });
  }

  return sections;
}

/** 分区 key → 分区；非法 key 回落「全部」（列表首项恒为全部）。 */
export function findWikiSection(sections: WikiSection[], key: string): WikiSection {
  return sections.find((section) => section.key === key) ?? sections[0];
}

/** 分区内已加载的主题（不做分类二次筛选）。 */
export function topicsInSection(topics: TopicCard[], section: WikiSection): TopicCard[] {
  return topics.filter((card) => section.topicIds.has(card.id));
}

/** 分区瓦片视图：`total` 是直属子节点总数，截断后仍如实返回（§7.2-17）。 */
export interface WikiSectionTilesView {
  tiles: WikiSectionTile[];
  total: number;
}

/**
 * 分区门户瓦片：子索引保持树内顺序，直属主题按「置顶 → 来源数 → 更新时间」排序；
 * 每区最多 `limit` 片，超出由调用方渲染「查看全部」（D6）。
 *
 * 封面与主题卡同一逻辑：主题瓦片取自身 `TopicCard.imageCover`，
 * 索引瓦片取调用方批量算好的子树封面（`loadIndexCovers`）；都没有就缺省。
 */
export function pickSectionTiles(
  section: WikiSection,
  topics: TopicCard[],
  limit = 12,
  indexCovers: ReadonlyMap<string, TopicImageCover> = new Map(),
): WikiSectionTilesView {
  const byId = new Map(topics.map((card) => [card.id, card]));
  const topicTiles = section.children
    .filter((tile) => tile.kind === "topic")
    .sort((left, right) => {
      const a = byId.get(left.id);
      const b = byId.get(right.id);
      // 超出主题页取数上限的瓦片没有正文可排序：排在已加载主题之后，按标题稳定排序。
      if (a && b) return compareTopicPriority(a, b);
      if (a) return -1;
      if (b) return 1;
      return left.title.localeCompare(right.title, "zh") || left.id.localeCompare(right.id);
    });
  const indexTiles = section.children
    .filter((tile) => tile.kind === "index")
    .map((tile) => ({ ...tile, imageCover: indexCovers.get(tile.id) ?? null }));
  const ordered = [
    ...indexTiles,
    ...topicTiles.map((tile) => ({ ...tile, imageCover: byId.get(tile.id)?.imageCover ?? null })),
  ];
  return { tiles: ordered.slice(0, Math.max(0, limit)), total: ordered.length };
}

/** 教程标签（D2）：分区子树主题的来源文档中带此标签者进入教程行。 */
export const TUTORIAL_TAG = "教程";

export interface WikiTutorialDoc {
  id: string;
  title: string;
  summary: string;
  updatedAt: number;
}

/**
 * 分区教程行：只认分区子树主题的**来源文档** + 「教程」标签（D2，不新增 docKind）。
 * 与主题来源同一口径：未声明的文档不冒充教程，跨分区文档不串区。
 */
export function pickSectionTutorials(
  docs: ReadonlyArray<Pick<TopicDocInput, "id" | "title" | "summary" | "tags" | "updatedAt">>,
  sectionTopics: TopicCard[],
  limit = 6,
): WikiTutorialDoc[] {
  const sourceIds = new Set<string>();
  for (const card of sectionTopics) for (const id of card.sourceDocIds) sourceIds.add(id);
  if (sourceIds.size === 0) return [];
  return docs
    .filter((doc) => sourceIds.has(doc.id) && documentTopicTags(doc).includes(TUTORIAL_TAG))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, limit))
    .map(({ id, title, summary, updatedAt }) => ({ id, title, summary, updatedAt }));
}

/** 当前范围内的分类：只保留命中主题的分类，计数按范围内重算。 */
export function categoriesInScope(
  categories: TopicCategory[],
  topics: TopicCard[],
): TopicCategory[] {
  const idsByKey = new Map<string, string[]>();
  for (const card of topics) {
    const list = idsByKey.get(card.categoryKey);
    if (list) list.push(card.id);
    else idsByKey.set(card.categoryKey, [card.id]);
  }
  return categories
    .map((category) => {
      const topicIds = idsByKey.get(category.key) ?? [];
      return { ...category, topicIds, docCount: topicIds.length };
    })
    .filter((category) => category.docCount > 0);
}

/** 主题优先级：置顶 → 来源数 → 更新时间 → id 稳定排序（常用页面 / 瓦片共用）。 */
function compareTopicPriority(a: TopicCard, b: TopicCard): number {
  return (
    Number(b.pinned) - Number(a.pinned) ||
    b.sourceCount - a.sourceCount ||
    b.updatedAt - a.updatedAt ||
    a.id.localeCompare(b.id)
  );
}

/**
 * 常用页面：置顶优先，其次来源数，再按更新时间。
 * P1 不引入浏览统计——标题旁会标注「置顶与高引用」，不伪造浏览量。
 */
export function pickCommonPages(topics: TopicCard[], limit = 5): TopicCard[] {
  return [...topics].sort(compareTopicPriority).slice(0, Math.max(0, limit));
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

/** 精选主题：重要主题优先，不足时用分区内高引用主题补齐。 */
export function pickFeaturedTopics(
  index: TopicIndex,
  sectionTopics: TopicCard[],
  limit = 3,
): TopicCard[] {
  const byId = new Map(sectionTopics.map((card) => [card.id, card]));
  const picked: TopicCard[] = [];
  const seen = new Set<string>();
  for (const id of index.importantTopicIds) {
    const card = byId.get(id);
    if (!card || seen.has(card.id)) continue;
    picked.push(card);
    seen.add(card.id);
    if (picked.length >= limit) return picked;
  }
  for (const card of pickCommonPages(sectionTopics, sectionTopics.length)) {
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

/** 主题封面 / 「N 图」徽标共用的画廊入口：只取该主题来源的正式附图。 */
export function topicGalleryHref(topicId: string): string {
  return `/docs/gallery?topic=${encodeURIComponent(topicId)}&inbox=formal`;
}

/**
 * 分类门户页地址：分类 key 原样编码进路径，可分享、可后退。
 * `section` 非「全部」时带上 `?idx=`，进分类页仍留在同一分区。
 */
export function categoryHref(
  categoryKey: string,
  params: { section?: string; status?: string } = {},
): string {
  const base = `/docs/wiki/c/${encodeURIComponent(categoryKey)}`;
  const search = new URLSearchParams();
  if (params.section && params.section !== SECTION_ALL_KEY) search.set("idx", params.section);
  if (params.status) search.set("status", params.status);
  const query = search.toString();
  return query ? `${base}?${query}` : base;
}

/** 待整理独立列表地址：只写非默认参数，保证可分享、可后退。 */
export function unfiledHref(params: { q?: string; page?: number; section?: string } = {}): string {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (params.page && params.page > 1) search.set("page", String(params.page));
  if (params.section && params.section !== SECTION_ALL_KEY) search.set("idx", params.section);
  const query = search.toString();
  return query ? `/docs/wiki/unfiled?${query}` : "/docs/wiki/unfiled";
}

/** 最近更改独立页地址：分区与分类筛选。 */
export function updatesHref(
  params: { section?: string; category?: string; level?: WikiUpdateLevel; day?: string } = {},
): string {
  const search = new URLSearchParams();
  if (params.section && params.section !== SECTION_ALL_KEY) search.set("idx", params.section);
  if (params.category) search.set("cat", params.category);
  if (params.level) search.set("level", params.level);
  if (params.day) search.set("day", params.day);
  const query = search.toString();
  return query ? `/docs/wiki/updates?${query}` : "/docs/wiki/updates";
}

/** 生成 Wiki 站内链接：只写非默认参数，保证可分享、可后退。 */
export function wikiHref(params: {
  section?: string;
  category?: string;
  view?: "portal" | "all";
  q?: string;
}): string {
  const search = new URLSearchParams();
  if (params.section && params.section !== SECTION_ALL_KEY) search.set("idx", params.section);
  if (params.category) search.set("cat", params.category);
  if (params.view === "all") search.set("view", "all");
  if (params.q) search.set("q", params.q);
  const query = search.toString();
  return query ? `/docs/wiki?${query}` : "/docs/wiki";
}

/**
 * URL 参数合法化：非法 idx/cat/view 一律回落，不抛错、不 404。
 * 旧 `?space=` 不再参与筛选，只把原值带回 `legacySpace` 供降级留痕（D7）。
 */
export function parseWikiQuery(
  raw: { idx?: string; cat?: string; q?: string; view?: string; space?: string },
  sections: Array<Pick<WikiSection, "key">>,
  categories: TopicCategory[],
): WikiQuery {
  const sectionKeys = new Set(sections.map((section) => section.key));
  const categoryKeys = new Set(categories.map((category) => category.key));

  const category = raw.cat && categoryKeys.has(raw.cat) ? raw.cat : undefined;
  const requested = raw.idx ?? "";
  const q = (raw.q ?? "").trim();
  const legacySpace = (raw.space ?? "").trim();
  return {
    section: sectionKeys.has(requested) ? requested : SECTION_ALL_KEY,
    category,
    view: raw.view === "all" ? "all" : "portal",
    ...(q ? { q } : {}),
    ...(legacySpace ? { legacySpace } : {}),
  };
}
