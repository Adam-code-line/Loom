/**
 * 知识回流更新流读模型（docs/00-总览与理念/第二大脑能力补全方案.md F1）。
 *
 * 数据源统一归并三路（读时拼装，不落冗余分区字段）：
 *   1. `WikiUpdate` 日志（文档 / 主题页 / 索引导语等内容与来源更新）；
 *   2. `WikiIndexChange` 导航审计（只映射 create-index / place / move / remove，
 *      整理动作不进更新流——F1 拍板 #5）；
 *   3. 当前 `WikiNavigationTree` + `TopicIndex`（分区归属 / 分类 / 标题 / stale 判定
 *      一律按**现在**的树解析，不存快照；文档删除后按缺失降级）。
 *
 * 权限：所有查询都按 `ownerId` 收口（知识库是 owner 私域）；目标文档不在 owner
 * 名下 / 已删除 → `available: false`（UI 不提供链接），不泄露共享文档内容。
 */

import { prisma } from "@/lib/db";
import type { WikiNavigationTree } from "@/lib/wiki/index-tree";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";
import { loadTopicIndex } from "@/lib/wiki/load";
import { SECTION_ALL_KEY, SECTION_UNPLACED_KEY } from "@/lib/wiki/navigation";
import type { TopicCard } from "@/lib/wiki/topics";
import {
  WIKI_INDEX_ACTION_TO_KIND,
  WIKI_NAV_SOURCE_TO_VIA,
  WIKI_UPDATE_KIND_LEVEL,
  WIKI_UPDATE_KIND_LABELS,
  groupSinceLastVisit,
  isInDayRange,
  isWikiUpdateKind,
  isWikiUpdateLevel,
  mapIndexChangeKind,
  parseDayKey,
  parseWikiUpdateDetail,
  summarizeUpdateCounts,
  summarizeWikiUpdate,
  type WikiSinceLastVisit,
  type WikiUpdateCounts,
  type WikiUpdateDetail,
  type WikiUpdateEntry,
  type WikiUpdateKind,
  type WikiUpdateLevel,
  type WikiUpdateVia,
} from "@/lib/wiki/updates-pure";
import {
  buildWikiSectionUpdates,
  type WikiSectionUpdateLimits,
  type WikiSectionUpdates,
} from "@/lib/wiki/updates-view";

export * from "@/lib/wiki/updates-pure";

/** 单次读模型最多扫描多少行（每路数据源各自封顶；命中上限返回 truncated）。 */
export const WIKI_UPDATE_SCAN_CAP = 500;
/** 更新页 / 摘要带默认条数上限。 */
export const WIKI_UPDATE_FEED_LIMIT = 100;
/** 通知聚合摘要的扫描上限（只需要计数）。 */
export const WIKI_UPDATE_COUNT_CAP = 300;

/** 只有这四个导航动作可能进更新流（其余在映射表里返回 null，不查库）。 */
const WIKI_UPDATE_CHANGE_ACTIONS = (Object.keys(WIKI_INDEX_ACTION_TO_KIND) as Array<
  keyof typeof WIKI_INDEX_ACTION_TO_KIND
>).filter((action) =>
  Object.values(WIKI_INDEX_ACTION_TO_KIND[action]).some((kind) => kind !== null),
);

export interface WikiUpdateContext {
  navigation: WikiNavigationTree;
  topics: readonly TopicCard[];
}

export interface ListWikiUpdatesOptions {
  /** 分区 key：根索引 id / `all` / `unplaced`；缺省 / `all` 不筛。 */
  sectionKey?: string;
  categoryKey?: string;
  level?: WikiUpdateLevel;
  /** 只取 createdAt > since 的更新（毫秒时间戳）。 */
  since?: number;
  /** 只取该本地日（`YYYY-MM-DD`）的更新；非法 / 缺省不筛。 */
  day?: string;
  limit?: number;
  /** 页面已加载过树与主题卡时直接传入，避免重复取数。 */
  context?: WikiUpdateContext;
}

export interface WikiUpdateFeed {
  entries: WikiUpdateEntry[];
  /** 过滤后命中条数（扫描上限内真实计数）。 */
  matched: number;
  /** 结果不完整（扫描上限或条数上限触发）。 */
  truncated: boolean;
  /** 原始数据源超过扫描上限。 */
  scanTruncated: boolean;
  /** 各层级命中数（应用 level 过滤之前；扫描上限内计数，供层级筛选条用）。 */
  byLevel: Record<WikiUpdateLevel, number>;
}

interface RawUpdateRow {
  id: string;
  level: WikiUpdateLevel;
  kind: WikiUpdateKind;
  documentId: string;
  detail: WikiUpdateDetail;
  actorId: string | null;
  createdAt: number;
}

/** 读取并归并两路原始更新（不解析标题 / 分区）。 */
async function loadRawUpdateRows(
  ownerId: string,
  since?: number,
  scanCap = WIKI_UPDATE_SCAN_CAP,
): Promise<{ rows: RawUpdateRow[]; truncated: boolean }> {
  const timeFilter = typeof since === "number" ? { gt: new Date(since) } : undefined;
  const [logRows, changeRows] = await Promise.all([
    prisma.wikiUpdate.findMany({
      where: { ownerId, ...(timeFilter ? { createdAt: timeFilter } : {}) },
      orderBy: { createdAt: "desc" },
      take: scanCap + 1,
    }),
    prisma.wikiIndexChange.findMany({
      where: {
        ownerId,
        action: { in: WIKI_UPDATE_CHANGE_ACTIONS },
        ...(timeFilter ? { createdAt: timeFilter } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: scanCap + 1,
    }),
  ]);
  const truncated = logRows.length > scanCap || changeRows.length > scanCap;
  const changeSlice = changeRows.slice(0, scanCap);
  const changeDocIds = [...new Set(changeSlice.map((row) => row.documentId))];
  const changeDocs = changeDocIds.length
    ? await prisma.document.findMany({
        where: { id: { in: changeDocIds }, ownerId },
        select: { id: true, docKind: true },
      })
    : [];
  const kindById = new Map(changeDocs.map((doc) => [doc.id, doc.docKind]));

  const rows: RawUpdateRow[] = [];
  for (const row of logRows.slice(0, scanCap)) {
    if (!isWikiUpdateKind(row.kind) || !isWikiUpdateLevel(row.level)) continue;
    rows.push({
      id: `u:${row.id}`,
      level: row.level,
      kind: row.kind,
      documentId: row.documentId,
      detail: parseWikiUpdateDetail(row.detail),
      actorId: row.actorId,
      createdAt: row.createdAt.getTime(),
    });
  }
  for (const change of changeSlice) {
    const kind = mapIndexChangeKind(change.action, kindById.get(change.documentId));
    if (!kind) continue;
    const sourceVia =
      (WIKI_NAV_SOURCE_TO_VIA as Record<string, WikiUpdateVia>)[change.source] ?? "manual";
    const detail: WikiUpdateDetail = { via: sourceVia };
    if (change.action === "create-index") {
      detail.toParentId = change.afterParentId ?? null;
    } else if (change.action === "remove") {
      detail.fromParentId = change.beforeParentId ?? null;
    } else {
      detail.fromParentId = change.action === "move" ? change.beforeParentId ?? null : null;
      detail.toParentId = change.afterParentId ?? null;
    }
    rows.push({
      id: `c:${change.id}`,
      level: WIKI_UPDATE_KIND_LEVEL[kind],
      kind,
      documentId: change.documentId,
      detail,
      actorId: change.actorId,
      createdAt: change.createdAt.getTime(),
    });
  }
  rows.sort((a, b) => b.createdAt - a.createdAt);
  return { rows, truncated };
}

export async function loadWikiUpdateContext(ownerId: string): Promise<WikiUpdateContext> {
  const [navigation, bundle] = await Promise.all([
    loadWikiIndexTree(ownerId),
    loadTopicIndex(ownerId),
  ]);
  return { navigation, topics: bundle.index.topics };
}

/** 文档所属的根索引 id（未归入任何索引 / 不存在返回 null）。 */
function rootIndexOf(
  documentId: string | null | undefined,
  navigation: WikiNavigationTree,
): string | null {
  if (!documentId) return null;
  const path = navigation.pathByDocId.get(documentId);
  if (path && path.length > 0) {
    const root = navigation.nodeById.get(path[0]);
    return root?.kind === "index" ? root.id : null;
  }
  const node = navigation.nodeById.get(documentId);
  return node?.kind === "index" ? node.id : null;
}

interface TitleSource {
  id: string;
  title: string;
}

function buildEntry(
  row: RawUpdateRow,
  navigation: WikiNavigationTree,
  topicsById: ReadonlyMap<string, TopicCard>,
  extraDocs: ReadonlyMap<string, TitleSource>,
): WikiUpdateEntry {
  const navNode = navigation.nodeById.get(row.documentId);
  const topicCard = topicsById.get(row.documentId);
  const extraDoc = extraDocs.get(row.documentId);
  const title = navNode?.title ?? topicCard?.title ?? extraDoc?.title ?? null;
  const targetsTopic =
    row.level === "topic" ||
    (row.level === "index" && (navNode?.kind === "topic" || topicCard !== undefined));

  let sectionId: string | null = null;
  let topicId: string | null = null;
  let topicTitle: string | null = null;
  let categoryKey: string | null = null;
  let categoryName: string | null = null;
  let sourceStale = false;

  if (row.level === "doc") {
    const path = navigation.pathByDocId.get(row.documentId) ?? [];
    const parentId = path.length >= 2 ? path[path.length - 2] : null;
    const parentNode = parentId ? navigation.nodeById.get(parentId) : undefined;
    if (parentNode?.kind === "topic") {
      topicId = parentNode.id;
      topicTitle = parentNode.title;
      const card = topicsById.get(parentNode.id);
      categoryKey = card?.categoryKey ?? null;
      categoryName = card?.categoryName ?? null;
      sourceStale = card?.status === "stale";
      sectionId = rootIndexOf(parentNode.id, navigation);
    }
  } else if (targetsTopic) {
    // 主题级条目，或索引级里「归位 / 移出」的目标是主题页：
    // 归位看现在挂在哪；移出后已不在树里，用变更前父索引补回原分区。
    let root = rootIndexOf(row.documentId, navigation);
    if (!root && row.detail.fromParentId) {
      root = rootIndexOf(row.detail.fromParentId, navigation);
    }
    sectionId = root;
    const card = topicsById.get(row.documentId);
    categoryKey = card?.categoryKey ?? null;
    categoryName = card?.categoryName ?? null;
  } else {
    // 索引级条目（新建索引 / 索引更新）：分区 = 它现在所属的根索引。
    const root =
      rootIndexOf(row.documentId, navigation) ??
      rootIndexOf(row.detail.toParentId, navigation) ??
      (navigation.nodeById.get(row.documentId)?.kind === "index" ? row.documentId : null);
    sectionId = root;
  }

  const sectionNode = sectionId ? navigation.nodeById.get(sectionId) : undefined;
  const sectionTitle = sectionId
    ? (sectionNode?.title ?? extraDocs.get(sectionId)?.title ?? null)
    : null;

  const titleOf = (id: string | null | undefined): string | null => {
    if (!id) return null;
    return navigation.nodeById.get(id)?.title ?? extraDocs.get(id)?.title ?? null;
  };
  const summary = summarizeWikiUpdate(row.kind, row.detail, {
    parentTitle: titleOf(row.detail.toParentId),
    fromParentTitle: titleOf(row.detail.fromParentId),
  });
  const fallbackTitle =
    row.level === "doc"
      ? "已删除的文档"
      : row.level === "topic" || targetsTopic
        ? "已删除的主题页"
        : "已删除的索引";

  return {
    id: row.id,
    level: row.level,
    kind: row.kind,
    kindLabel: WIKI_UPDATE_KIND_LABELS[row.kind],
    documentId: row.documentId,
    title: title ?? fallbackTitle,
    topicId,
    topicTitle,
    sectionId,
    sectionTitle,
    categoryKey,
    categoryName,
    detail: row.detail,
    summary,
    actorId: row.actorId,
    createdAt: row.createdAt,
    available: title !== null,
    sourceStale,
  };
}

function matchesSection(entry: WikiUpdateEntry, sectionKey: string | undefined): boolean {
  if (!sectionKey || sectionKey === SECTION_ALL_KEY) return true;
  if (sectionKey === SECTION_UNPLACED_KEY) return entry.sectionId === null;
  return entry.sectionId === sectionKey;
}

interface ScopedUpdateEntries {
  entries: WikiUpdateEntry[];
  byLevel: Record<WikiUpdateLevel, number>;
  scanTruncated: boolean;
}

/** 归并两路数据源 + 当前树解析，按分区 / 分类 / 游标 / 日期过滤（不按层级筛、不限量）。 */
async function collectScopedUpdateEntries(
  ownerId: string,
  options: Pick<
    ListWikiUpdatesOptions,
    "sectionKey" | "categoryKey" | "since" | "day" | "context"
  >,
): Promise<ScopedUpdateEntries> {
  const { rows, truncated: scanTruncated } = await loadRawUpdateRows(ownerId, options.since);
  const byLevel: Record<WikiUpdateLevel, number> = { index: 0, topic: 0, doc: 0 };
  const dayRange = parseDayKey(options.day);
  if (rows.length === 0) {
    return { entries: [], byLevel, scanTruncated };
  }
  const context = options.context ?? (await loadWikiUpdateContext(ownerId));
  const topicsById = new Map(context.topics.map((topic) => [topic.id, topic]));
  const neededIds = new Set<string>();
  for (const row of rows) {
    if (!context.navigation.nodeById.has(row.documentId) && !topicsById.has(row.documentId)) {
      neededIds.add(row.documentId);
    }
    if (row.detail.fromParentId) neededIds.add(row.detail.fromParentId);
    if (row.detail.toParentId) neededIds.add(row.detail.toParentId);
  }
  const extraDocs = neededIds.size
    ? await prisma.document.findMany({
        where: { id: { in: [...neededIds] }, ownerId },
        select: { id: true, title: true },
      })
    : [];
  const extraById = new Map(extraDocs.map((doc) => [doc.id, doc]));

  const entries = rows
    .map((row) => buildEntry(row, context.navigation, topicsById, extraById))
    .filter((entry) => {
      if (!matchesSection(entry, options.sectionKey)) return false;
      if (options.categoryKey && entry.categoryKey !== options.categoryKey) return false;
      if (!isInDayRange(entry.createdAt, dayRange)) return false;
      return true;
    });
  for (const entry of entries) byLevel[entry.level] += 1;
  return { entries, byLevel, scanTruncated };
}

/**
 * 更新流读模型：归并两路数据源 + 当前树解析，按分区 / 分类 / 层级 / 游标过滤，
 * 返回带诚实截断标记的结果。没有任何更新时零额外查询。
 */
export async function listWikiUpdates(
  ownerId: string,
  options: ListWikiUpdatesOptions = {},
): Promise<WikiUpdateFeed> {
  const limit = Math.max(1, Math.min(options.limit ?? WIKI_UPDATE_FEED_LIMIT, WIKI_UPDATE_SCAN_CAP));
  const { entries, byLevel, scanTruncated } = await collectScopedUpdateEntries(ownerId, options);
  const filtered = options.level
    ? entries.filter((entry) => entry.level === options.level)
    : entries;
  const sliced = filtered.slice(0, limit);
  return {
    entries: sliced,
    matched: filtered.length,
    truncated: scanTruncated || filtered.length > sliced.length,
    scanTruncated,
    byLevel,
  };
}

/**
 * 分区门户 / 右栏 / 更新页的分层视图：同一份归并结果切成索引 / 主题页 / 文档三片，
 * 每片独立限量并带诚实 truncated；只查一次库。
 */
export async function loadWikiSectionUpdates(
  ownerId: string,
  options: {
    sectionKey?: string;
    categoryKey?: string;
    /** 只取该本地日（`YYYY-MM-DD`）；缺省 / 非法不筛。 */
    day?: string;
    context?: WikiUpdateContext;
    limits?: Partial<WikiSectionUpdateLimits>;
  } = {},
): Promise<WikiSectionUpdates> {
  const { entries, scanTruncated } = await collectScopedUpdateEntries(ownerId, {
    sectionKey: options.sectionKey,
    categoryKey: options.categoryKey,
    day: options.day,
    context: options.context,
  });
  return buildWikiSectionUpdates(entries, { limits: options.limits, scanTruncated });
}

/**
 * 自 `since` 以来的各层更新计数（铃铛 knowledge 聚合项用；不解析标题 / 分区，
 * 只读结构与层级）。`since` 为 null 返回全 0（从未读过 = 还没建立游标，不推）。
 */
export async function loadWikiUpdateCounts(
  ownerId: string,
  since: number | null,
  scanCap = WIKI_UPDATE_COUNT_CAP,
): Promise<WikiUpdateCounts> {
  if (since === null) return summarizeUpdateCounts([], false);
  const { rows, truncated } = await loadRawUpdateRows(ownerId, since, scanCap);
  return summarizeUpdateCounts(
    rows.map((row) => ({ level: row.level, createdAt: row.createdAt })),
    truncated,
  );
}

/**
 * 「自你上次来」摘要带数据：只取 `createdAt > seenAt` 的更新并按层级分组封顶。
 * 首次访问（seenAt 为 null）或期间没有更新返回 null（页面不渲染摘要带）。
 */
export async function loadWikiSinceLastVisit(
  ownerId: string,
  seenAt: number | null,
  context?: WikiUpdateContext,
): Promise<WikiSinceLastVisit | null> {
  if (seenAt === null) return null;
  const feed = await listWikiUpdates(ownerId, {
    since: seenAt,
    limit: WIKI_UPDATE_SCAN_CAP,
    context,
  });
  if (feed.entries.length === 0) return null;
  const grouped = groupSinceLastVisit(feed.entries);
  return {
    ...grouped,
    truncated: grouped.truncated || feed.truncated,
    counts: { ...grouped.counts, truncated: grouped.counts.truncated || feed.truncated },
  };
}
