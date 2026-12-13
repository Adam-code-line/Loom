/**
 * 索引自动归位判定（docs/04-知识区与Wiki/索引树可视化维护与自动归位方案.md §四）。
 *
 * 纯函数、零 IO：只回答「这些未放置主题该进哪个**已有**索引」。
 * 三条硬边界：
 *   - **只归入已有索引**，绝不创建索引（索引是比主题高一层的分类，数量少而稳）；
 *   - 已有导航位置的主题一律不搬（用户 / 自动放置过都算）；
 *   - 多候选同分时停在收件箱，不猜。
 *
 * 判定优先级（与方案 §4.2 一致，可解释）：
 *   1. 索引 originKey 显式指向主题的根目录（`folder:<id>`）；
 *   2. 索引标题归一后等于主题所属根目录名；
 *   3. 索引标题归一后等于主题的某个标签；
 *   4. 都没有 → 没有匹配索引，留未归入。
 */

import { INDEX_PAGE_TITLE } from "./index-tree";
import { normalizeTitle } from "./title";

export interface AutoPlaceTopicInput {
  documentId: string;
  /** 主题所属根目录名；没有目录时为 null。 */
  folderName: string | null;
  /** 根目录 key（`folder:<id>`），用于索引 originKey 精确命中。 */
  folderKey: string | null;
  /** 主题标签（已归一）。 */
  tags: readonly string[];
}

export interface AutoPlaceIndexInput {
  documentId: string;
  title: string;
  /** 仅首次回填写入的幂等键；自动归位只把它当提示，不据此改已有归属。 */
  originKey: string | null;
}

export interface AutoPlaceRow {
  documentId: string;
  parentId: string | null;
  position: number;
}

export type AutoPlaceMatchReason = "origin-key" | "folder-name" | "tag";

export type AutoPlaceSkipReason = "already-placed" | "no-match" | "ambiguous";

export interface AutoPlacePlanItem {
  documentId: string;
  parentId: string;
  position: number;
  /** 命中依据：写进审计，用户能看懂为什么放在这里。 */
  reason: AutoPlaceMatchReason;
}

export interface AutoPlaceSkip {
  documentId: string;
  reason: AutoPlaceSkipReason;
  /** ambiguous 时的候选索引 id，便于未来提案展示。 */
  candidates?: string[];
}

export interface WikiAutoPlacePlan {
  placements: AutoPlacePlanItem[];
  skipped: AutoPlaceSkip[];
}

/** 候选索引（快照与同名重复由调用方与判定共同处理）。 */
function usableIndexes(
  indexes: readonly AutoPlaceIndexInput[],
): AutoPlaceIndexInput[] {
  return indexes.filter((index) => index.title !== INDEX_PAGE_TITLE);
}

/**
 * 生成自动归位计划。
 *
 * `rows` 传全部导航关系行：既用于跳过已放置主题，也用于给每个目标索引
 * 追加顺序（同一批内连续递增，不覆盖人工排好的兄弟位置）。
 */
export function planWikiAutoPlacement(input: {
  topics: readonly AutoPlaceTopicInput[];
  indexes: readonly AutoPlaceIndexInput[];
  rows: readonly AutoPlaceRow[];
}): WikiAutoPlacePlan {
  const placedIds = new Set(input.rows.map((row) => row.documentId));
  const indexes = usableIndexes(input.indexes);

  const byOriginKey = new Map<string, AutoPlaceIndexInput>();
  const byNormalizedTitle = new Map<string, AutoPlaceIndexInput[]>();
  for (const index of indexes) {
    if (index.originKey) byOriginKey.set(index.originKey, index);
    const key = normalizeTitle(index.title);
    if (!key) continue;
    const list = byNormalizedTitle.get(key) ?? [];
    list.push(index);
    byNormalizedTitle.set(key, list);
  }

  const nextPosition = new Map<string | null, number>();
  for (const row of input.rows) {
    const key = row.parentId;
    nextPosition.set(key, Math.max(nextPosition.get(key) ?? 0, row.position + 1));
  }
  const cursorFor = (parentId: string): number => {
    const cursor = nextPosition.get(parentId) ?? 0;
    nextPosition.set(parentId, cursor + 1);
    return cursor;
  };

  const placements: AutoPlacePlanItem[] = [];
  const skipped: AutoPlaceSkip[] = [];

  for (const topic of input.topics) {
    if (placedIds.has(topic.documentId)) {
      skipped.push({ documentId: topic.documentId, reason: "already-placed" });
      continue;
    }

    // 1. originKey 精确命中：索引由该目录回填而来，是最强信号。
    const originMatch = topic.folderKey
      ? byOriginKey.get(topic.folderKey)
      : undefined;
    if (originMatch) {
      placements.push({
        documentId: topic.documentId,
        parentId: originMatch.documentId,
        position: cursorFor(originMatch.documentId),
        reason: "origin-key",
      });
      continue;
    }

    // 2/3. 标题等于根目录名或任一标签；同一提案内去重。
    const matches = new Map<string, AutoPlaceMatchReason>();
    const addMatches = (name: string | null, reason: AutoPlaceMatchReason): void => {
      if (!name) return;
      const key = normalizeTitle(name);
      if (!key) return;
      for (const index of byNormalizedTitle.get(key) ?? []) {
        if (!matches.has(index.documentId)) matches.set(index.documentId, reason);
      }
    };
    addMatches(topic.folderName, "folder-name");
    for (const tag of topic.tags) addMatches(tag, "tag");

    if (matches.size === 1) {
      const [documentId, reason] = [...matches.entries()][0];
      placements.push({
        documentId: topic.documentId,
        parentId: documentId,
        position: cursorFor(documentId),
        reason,
      });
      continue;
    }
    if (matches.size > 1) {
      skipped.push({
        documentId: topic.documentId,
        reason: "ambiguous",
        candidates: [...matches.keys()].sort(),
      });
      continue;
    }
    // 没有匹配索引：留在未归入，不自动新建索引。
    skipped.push({ documentId: topic.documentId, reason: "no-match" });
  }

  return { placements, skipped };
}
