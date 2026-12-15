/**
 * 知识回流更新流的展示投影（纯函数，零 IO）。
 *
 * 把读模型产出的 `WikiUpdateEntry` 切成三层视图（索引 / 主题页 / 文档）并映射到
 * 现有 Wiki 列表行模型 `WikiRecentUpdate`（兼容无更新日志时的 updatedAt 降级行）。
 * 分区门户、右栏与 `/docs/wiki/updates` 共用这里的口径，页面不各写一套。
 */

import type { WikiRecentUpdate } from "@/lib/wiki/navigation";
import type { TopicStatus } from "@/lib/wiki/topics";
import type {
  WikiSinceLastVisit,
  WikiUpdateEntry,
  WikiUpdateLevel,
} from "@/lib/wiki/updates-pure";

/** 分区门户 / 右栏默认条数：索引短提示 3 条、主题级 8 条、文档级折叠 8 条。 */
export const WIKI_SECTION_UPDATE_LIMITS = {
  index: 3,
  topics: 8,
  docs: 8,
} as const;
export type WikiSectionUpdateLimits = {
  [K in keyof typeof WIKI_SECTION_UPDATE_LIMITS]: number;
};

export interface WikiUpdateSlice {
  entries: WikiUpdateEntry[];
  /** 命中总数：未截断时精确；truncated 为 true 时是下限。 */
  total: number;
  truncated: boolean;
}

export interface WikiSectionUpdates {
  index: WikiUpdateSlice;
  topics: WikiUpdateSlice;
  docs: WikiUpdateSlice;
  /** 原始数据源超过扫描上限：所有 total 只代表已扫描到的部分。 */
  scanTruncated: boolean;
}

function sliceLevel(
  entries: readonly WikiUpdateEntry[],
  level: WikiUpdateLevel,
  limit: number,
  scanTruncated: boolean,
): WikiUpdateSlice {
  const all = entries.filter((entry) => entry.level === level);
  const shown = all.slice(0, Math.max(0, limit));
  return {
    entries: shown,
    total: all.length,
    truncated: scanTruncated || all.length > shown.length,
  };
}

export function buildWikiSectionUpdates(
  entries: readonly WikiUpdateEntry[],
  options: { limits?: Partial<WikiSectionUpdateLimits>; scanTruncated?: boolean } = {},
): WikiSectionUpdates {
  const limits = { ...WIKI_SECTION_UPDATE_LIMITS, ...options.limits };
  const scanTruncated = options.scanTruncated ?? false;
  return {
    index: sliceLevel(entries, "index", limits.index, scanTruncated),
    topics: sliceLevel(entries, "topic", limits.topics, scanTruncated),
    docs: sliceLevel(entries, "doc", limits.docs, scanTruncated),
    scanTruncated,
  };
}

export interface WikiUpdateFeedSelection {
  entries: WikiUpdateEntry[];
  /** 过滤后命中总数（扫描上限内计数；scanTruncated 时是下限）。 */
  matched: number;
  truncated: boolean;
}

/**
 * 更新页用：把分层切片按选定层级合并回时间倒序并限量。
 * `level` 缺省 = 全部层级混合；切片的单层上限需 ≥ 这里的 limit（调用方传同一上限）。
 */
export function selectUpdateFeed(
  view: WikiSectionUpdates,
  options: { level?: WikiUpdateLevel; limit: number },
): WikiUpdateFeedSelection {
  const source: WikiUpdateSlice = options.level
    ? options.level === "topic"
      ? view.topics
      : options.level === "index"
        ? view.index
        : view.docs
    : {
        entries: [...view.index.entries, ...view.topics.entries, ...view.docs.entries],
        total: view.index.total + view.topics.total + view.docs.total,
        truncated: view.index.truncated || view.topics.truncated || view.docs.truncated,
      };
  const sorted = [...source.entries].sort(
    (a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id),
  );
  const shown = sorted.slice(0, Math.max(0, options.limit));
  return {
    entries: shown,
    matched: source.total,
    truncated: view.scanTruncated || source.total > shown.length,
  };
}

export function topicStatusMapOf(
  topics: ReadonlyArray<{ id: string; status: TopicStatus }>,
): Map<string, TopicStatus> {
  return new Map(topics.map((topic) => [topic.id, topic.status]));
}

/** 「自你上次来」摘要覆盖的条目 id：统一更新面板据此给对应行标「新」。 */
export function newUpdateIdsOf(summary: WikiSinceLastVisit | null): ReadonlySet<string> {
  if (!summary) return new Set();
  const ids = new Set<string>();
  for (const entry of [...summary.index, ...summary.topics, ...summary.docs]) ids.add(entry.id);
  return ids;
}

/** 更新流条目 → 现有列表行模型；主题状态按当前 TopicIndex 查，不存在则不带状态点。 */
export function toRecentUpdateItem(
  entry: WikiUpdateEntry,
  statusByTopic?: ReadonlyMap<string, TopicStatus>,
): WikiRecentUpdate {
  return {
    id: entry.id,
    documentId: entry.documentId,
    title: entry.title,
    categoryKey: entry.categoryKey ?? "",
    categoryName: entry.categoryName ?? "",
    status: statusByTopic?.get(entry.documentId),
    updatedAt: entry.createdAt,
    kindLabel: entry.kindLabel,
    summary: entry.summary,
    available: entry.available,
  };
}
