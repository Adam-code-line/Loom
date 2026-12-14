/**
 * Wiki 统一索引树首次回填（docs/04-知识区与Wiki/Wiki统一索引树方案.md §十）。
 *
 * 纯函数部分只产出「计划」，不写库：
 *   - Folder 分类：复用唯一同名索引；没有则计划新建（originKey = 分类键）；
 *   - 标签分类：只复用唯一同名索引，绝不为每个标签批量造同名索引；
 *   - 无来源 / 未分类 / 同名冲突 / 已有导航位置：进入 skipped 或 conflicts，不猜、不覆盖人工位置；
 *   - 顺序：索引按分类顺序与名称，主题按置顶 → 标题 → id 生成初始 position。
 *
 * 影子校验复用同一棵树：正式主题必须恰好出现一次，来源不能丢，旧分类能定位的主题
 * 必须落在预期索引路径里。切换 UI 前用它逐项比对，而不是让各页面各自试错。
 */

import {
  INDEX_PAGE_TITLE,
  type WikiNavigationRow,
  type WikiNavigationTree,
  type WikiTopicTreeNode,
} from "./index-tree";
import {
  FOLDER_CATEGORY_PREFIX,
  SOURCELESS_KEY,
  TAG_CATEGORY_PREFIX,
  UNCATEGORIZED_KEY,
  type TopicCard,
  type TopicCategory,
} from "./topics";

export interface BackfillIndexDoc {
  id: string;
  title: string;
}

export interface BackfillNodeRow extends WikiNavigationRow {
  originKey: string | null;
}

export interface WikiBackfillContainer {
  /** 分类键（folder:<id> / tag:<name>）。 */
  key: string;
  title: string;
  originKey: string;
  /** 复用已有索引页；null = 需要新建。 */
  documentId: string | null;
  /** 已有节点的父级；新建 / 根为 null。 */
  parentId: string | null;
  position: number;
  /** 是否已有导航节点（false 时 apply 需要建根节点）。 */
  hasNode: boolean;
}

export interface WikiBackfillPlacement {
  documentId: string;
  kind: "index" | "topic";
  /** 主题放置的目标分类键；根索引为 null。 */
  containerKey: string | null;
  position: number;
  /** 根索引首次登记时写入的幂等键。 */
  originKey?: string;
}

export type WikiBackfillSkipReason =
  | "already-placed"
  | "unplaced-tag"
  | "uncategorized"
  | "sourceless"
  | "duplicate-index-name";

export interface WikiBackfillSkip {
  documentId: string;
  title: string;
  reason: WikiBackfillSkipReason;
  detail?: string;
}

export interface WikiBackfillPlanStats {
  topics: number;
  placedTopics: number;
  unplacedTopics: number;
  /** 已有索引页本次登记为根节点的数量（含被分类复用的索引）。 */
  indexesRegistered: number;
  /** 需要新建的索引页数量。 */
  indexesToCreate: number;
}

export interface WikiBackfillPlan {
  ownerId: string;
  containers: WikiBackfillContainer[];
  placements: WikiBackfillPlacement[];
  /** 只补齐空 originKey，不改人工位置。 */
  originKeyUpdates: Array<{ documentId: string; originKey: string }>;
  skipped: WikiBackfillSkip[];
  stats: WikiBackfillPlanStats;
}

export interface BuildWikiBackfillPlanInput {
  ownerId: string;
  topics: readonly TopicCard[];
  categories: readonly TopicCategory[];
  indexes: readonly BackfillIndexDoc[];
  rows: readonly BackfillNodeRow[];
  /** 全局《知识库索引》不参与导航树；默认取 index-page 的固定标题。 */
  snapshotTitle?: string;
}

function topicPositionSort(a: TopicCard, b: TopicCard): number {
  return (
    Number(b.pinned) - Number(a.pinned) ||
    a.title.localeCompare(b.title, "zh") ||
    a.id.localeCompare(b.id)
  );
}

/**
 * 生成回填计划（dry-run 与 apply 共用）。
 *
 * 输入应来自业务全集（`loadTopicIndex(ownerId, { full: true })`），
 * 不能用 Wiki 首页的展示上限；否则回填会静默漏掉超出上限的主题。
 */
export function buildWikiBackfillPlan(
  input: BuildWikiBackfillPlanInput,
): WikiBackfillPlan {
  const snapshotTitle = input.snapshotTitle ?? INDEX_PAGE_TITLE;
  const topicById = new Map(input.topics.map((topic) => [topic.id, topic]));
  const rowByDoc = new Map(input.rows.map((row) => [row.documentId, row]));
  const skipped: WikiBackfillSkip[] = [];
  const placements: WikiBackfillPlacement[] = [];
  const containers: WikiBackfillContainer[] = [];
  const originKeyUpdates: Array<{ documentId: string; originKey: string }> = [];

  const existingIndexes = input.indexes.filter(
    (doc) => doc.title !== snapshotTitle,
  );
  const existingByName = new Map<string, BackfillIndexDoc[]>();
  for (const doc of existingIndexes) {
    const list = existingByName.get(doc.title) ?? [];
    list.push(doc);
    existingByName.set(doc.title, list);
  }

  // 已占用的根位置之后追加，保证人工排好的根索引不被重排。
  let nextRootPosition = 0;
  for (const row of input.rows) {
    if (row.parentId === null) {
      nextRootPosition = Math.max(nextRootPosition, row.position + 1);
    }
  }

  // 现有但还没登记的正式索引页：先登记为根节点。
  const unregisteredIndexes = existingIndexes
    .filter((doc) => !rowByDoc.has(doc.id))
    .sort((a, b) => a.title.localeCompare(b.title, "zh") || a.id.localeCompare(b.id));
  const rootPlacementById = new Map<string, WikiBackfillPlacement>();
  for (const doc of unregisteredIndexes) {
    const placement: WikiBackfillPlacement = {
      documentId: doc.id,
      kind: "index",
      containerKey: null,
      position: nextRootPosition,
    };
    nextRootPosition += 1;
    placements.push(placement);
    rootPlacementById.set(doc.id, placement);
  }

  // 主题初始位置从已有子节点的最大 position 之后追加，不覆盖人工排序。
  const nextTopicPosition = new Map<string, number>();
  for (const row of input.rows) {
    if (!row.parentId) continue;
    const key = `doc:${row.parentId}`;
    nextTopicPosition.set(
      key,
      Math.max(nextTopicPosition.get(key) ?? 0, row.position + 1),
    );
  }

  const plannedByName = new Map<string, WikiBackfillContainer>();

  const reuseExisting = (
    category: TopicCategory,
    doc: BackfillIndexDoc,
  ): WikiBackfillContainer => {
    const row = rowByDoc.get(doc.id);
    const rootPlacement = rootPlacementById.get(doc.id);
    if (!row?.originKey) {
      originKeyUpdates.push({ documentId: doc.id, originKey: category.key });
    }
    if (rootPlacement && !rootPlacement.originKey) {
      rootPlacement.originKey = category.key;
    }
    return {
      key: category.key,
      title: category.name,
      originKey: category.key,
      documentId: doc.id,
      parentId: row?.parentId ?? null,
      position: row?.position ?? rootPlacement?.position ?? 0,
      hasNode: Boolean(row),
    };
  };

  const createContainer = (category: TopicCategory): WikiBackfillContainer => {
    const container: WikiBackfillContainer = {
      key: category.key,
      title: category.name,
      originKey: category.key,
      documentId: null,
      parentId: null,
      position: nextRootPosition,
      hasNode: false,
    };
    nextRootPosition += 1;
    containers.push(container);
    plannedByName.set(category.name, container);
    return container;
  };

  const seenTopics = new Set<string>();

  for (const category of input.categories) {
    const categoryTopics = category.topicIds
      .map((id) => topicById.get(id))
      .filter((topic): topic is TopicCard => Boolean(topic))
      .sort(topicPositionSort);
    for (const topic of categoryTopics) seenTopics.add(topic.id);

    if (category.key === UNCATEGORIZED_KEY || category.key === SOURCELESS_KEY) {
      // 无来源 / 未分类都不建索引：一个提示去补来源，一个提示分类缺失（M13）。
      for (const topic of categoryTopics) {
        skipped.push({
          documentId: topic.id,
          title: topic.title,
          reason: category.key === SOURCELESS_KEY ? "sourceless" : "uncategorized",
        });
      }
      continue;
    }

    const existing = existingByName.get(category.name) ?? [];
    let container: WikiBackfillContainer | undefined;

    if (existing.length > 1) {
      for (const topic of categoryTopics) {
        skipped.push({
          documentId: topic.id,
          title: topic.title,
          reason: "duplicate-index-name",
          detail: `同名索引 ${existing.length} 个`,
        });
      }
      continue;
    }

    if (existing.length === 1) {
      container = reuseExisting(category, existing[0]);
    } else if (category.key.startsWith(FOLDER_CATEGORY_PREFIX)) {
      container =
        plannedByName.get(category.name) ?? createContainer(category);
    } else if (category.key.startsWith(TAG_CATEGORY_PREFIX)) {
      // 标签只复用唯一同名索引；没有就保留未归入索引，不为每个标签造页。
      container = plannedByName.get(category.name);
      if (!container) {
        for (const topic of categoryTopics) {
          skipped.push({
            documentId: topic.id,
            title: topic.title,
            reason: "unplaced-tag",
            detail: category.name,
          });
        }
        continue;
      }
    } else {
      for (const topic of categoryTopics) {
        skipped.push({
          documentId: topic.id,
          title: topic.title,
          reason: "uncategorized",
        });
      }
      continue;
    }

    if (!container) continue;

    // 同一个新建容器可能被多个分类复用（同名 Folder / Tag）：只建一次。
    if (!containers.includes(container)) containers.push(container);

    const cursorKey = container.documentId
      ? `doc:${container.documentId}`
      : `new:${container.key}`;
    let cursor = nextTopicPosition.get(cursorKey) ?? 0;

    for (const topic of categoryTopics) {
      if (rowByDoc.has(topic.id)) {
        skipped.push({
          documentId: topic.id,
          title: topic.title,
          reason: "already-placed",
        });
        continue;
      }
      placements.push({
        documentId: topic.id,
        kind: "topic",
        containerKey: container.key,
        position: cursor,
      });
      cursor += 1;
    }
    nextTopicPosition.set(cursorKey, cursor);
  }

  for (const topic of input.topics) {
    if (seenTopics.has(topic.id)) continue;
    skipped.push({
      documentId: topic.id,
      title: topic.title,
      reason: "uncategorized",
    });
  }

  const dedupedOriginKeyUpdates = [
    ...new Map(originKeyUpdates.map((item) => [item.documentId, item])).values(),
  ];
  const alreadyPlaced = skipped.filter(
    (item) => item.reason === "already-placed",
  ).length;
  const placedTopics =
    placements.filter((item) => item.kind === "topic").length + alreadyPlaced;
  const indexesToCreate = containers.filter((item) => !item.documentId).length;

  return {
    ownerId: input.ownerId,
    containers,
    placements,
    originKeyUpdates: dedupedOriginKeyUpdates,
    skipped,
    stats: {
      topics: input.topics.length,
      placedTopics,
      unplacedTopics: input.topics.length - placedTopics,
      indexesRegistered:
        placements.filter((item) => item.kind === "index").length +
        indexesToCreate,
      indexesToCreate,
    },
  };
}

/* ------------------------------ 影子校验 ------------------------------ */

export interface WikiShadowComparisonInput {
  /** 旧投影里的正式主题（TopicCard）。 */
  topics: readonly TopicCard[];
  tree: WikiNavigationTree;
  /** 回填计划预期的「主题 → 索引 documentId」；新建索引用 apply 返回的映射补齐。 */
  expectedIndexByTopic: ReadonlyMap<string, string>;
}

export interface WikiShadowComparison {
  ok: boolean;
  /** 旧投影有、树里没有的主题。 */
  missingTopics: string[];
  /** 树里有、旧投影没有的主题。 */
  extraTopics: string[];
  /** 旧分类能定位、但树路径里没有预期索引的主题。 */
  misplacedTopics: Array<{
    topicId: string;
    expectedIndexId: string;
    actualPath: string[];
  }>;
  /** 主题声明了来源，但树节点里丢了。 */
  missingSources: Array<{ topicId: string; sourceId: string }>;
}

export function compareWikiIndexTreeShadow(
  input: WikiShadowComparisonInput,
): WikiShadowComparison {
  const treeTopics = new Map<string, WikiTopicTreeNode>();
  for (const node of input.tree.nodeById.values()) {
    if (node.kind === "topic") treeTopics.set(node.id, node);
  }
  const expectedTopicIds = new Set(input.topics.map((topic) => topic.id));

  const missingTopics = [...expectedTopicIds].filter((id) => !treeTopics.has(id));
  const extraTopics = [...treeTopics.keys()].filter((id) => !expectedTopicIds.has(id));

  const misplacedTopics: WikiShadowComparison["misplacedTopics"] = [];
  for (const topic of input.topics) {
    const expectedIndexId = input.expectedIndexByTopic.get(topic.id);
    if (!expectedIndexId) continue;
    const path = input.tree.pathByDocId.get(topic.id) ?? [];
    if (!path.includes(expectedIndexId)) {
      misplacedTopics.push({
        topicId: topic.id,
        expectedIndexId,
        actualPath: path,
      });
    }
  }

  const missingSources: WikiShadowComparison["missingSources"] = [];
  for (const topic of input.topics) {
    const node = treeTopics.get(topic.id);
    if (!node) continue;
    const sources = new Set(node.sourceDocIds);
    for (const sourceId of topic.sourceDocIds) {
      if (!sources.has(sourceId)) missingSources.push({ topicId: topic.id, sourceId });
    }
  }

  return {
    ok:
      missingTopics.length === 0 &&
      extraTopics.length === 0 &&
      misplacedTopics.length === 0 &&
      missingSources.length === 0,
    missingTopics,
    extraTopics,
    misplacedTopics,
    missingSources,
  };
}
