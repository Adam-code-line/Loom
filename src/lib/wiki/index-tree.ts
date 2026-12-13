/**
 * Wiki 统一索引树（docs/04-知识区与Wiki/Wiki统一索引树方案.md §七）。
 *
 * 纯函数、零 IO：页面 RSC / loader 负责取数，这里只回答「这棵树长什么样」。
 *
 * 三条边界：
 *   - 内容层与导航层分离：`WikiIndexNode` 只决定索引 / 主题放在哪、顺序多少；
 *     来源文档仍由 `Document.sourceDocIds` 展开，不在这里复制成员关系。
 *   - 主导航单父：一个文档最多一个父索引；多主题引用同一来源时，
 *     按显式树先序首个已放置主题展开，其余主题进 `alsoIn`。
 *   - 坏数据只降级不吞树：环、孤儿父节点、草稿 / 非法类型与缺失文档
 *     集中记录到 `invalidNodes`，子节点尽可能上移，绝不递归溢出或整棵树空白。
 */

import { isIndexDoc, isTopicDoc } from "@/lib/documents/taxonomy";

/** 可成为导航节点的文档类型（索引 / 主题）。 */
export function isWikiNodeDocument(doc: {
  docKind: string | null | undefined;
  inbox: boolean;
}): boolean {
  return !doc.inbox && (isIndexDoc(doc) || isTopicDoc(doc));
}

/**
 * 全局《知识库索引》快照的固定标题。
 *
 * 快照是统一树的**输出**：它的 `docKind` 也是 index，但没有导航关系行。
 * 若参与建树就会变成一个「0 个主题」的假根索引，所以建树时按标题排除。
 * 常量放这里而不是 `index-page`，是因为读模型与建树纯函数都要用它，
 * 反向依赖会让纯树模块引入页面渲染层。
 */
export const INDEX_PAGE_TITLE = "知识库索引";

/** 是否是全局《知识库索引》快照文档（不参与导航树）。 */
export function isIndexSnapshotDoc(doc: {
  docKind: string | null | undefined;
  title: string;
}): boolean {
  return isIndexDoc(doc) && doc.title === INDEX_PAGE_TITLE;
}

/** 导航关系行：与 `WikiIndexNode` 的取数字段一一对应。 */
export interface WikiNavigationRow {
  documentId: string;
  parentId: string | null;
  position: number;
  /** 位置最后决定者（manual / auto / backfill）；结构工作台用于区分自动归位。 */
  managedBy?: string;
  /** 用户锁定：自动归位与 Agent 提案跳过，手动仍可调整。 */
  locked?: boolean;
}

/** 参与建树的索引 / 主题文档（可含草稿与非法类型，由纯函数集中降级）。 */
export interface WikiNodeDocument {
  id: string;
  title: string;
  docKind: string;
  inbox: boolean;
  pinned?: boolean;
  updatedAt: number;
  /** 主题导语（全局快照展示用）；索引页忽略。 */
  summary?: string;
  /** 主题来源声明；索引页忽略。JSON 列在 loader 层已解析成数组。 */
  sourceDocIds?: readonly string[];
  ownerId?: string;
}

/** 主题来源叶子（只包含可见、正式、仍存在的文档）。 */
export interface WikiSourceDocument {
  id: string;
  title: string;
  updatedAt: number;
}

export interface BuildWikiIndexTreeInput {
  rows: readonly WikiNavigationRow[];
  documents: readonly WikiNodeDocument[];
  sourceDocs?: readonly WikiSourceDocument[];
  currentDocId?: string;
}

export interface WikiDocLeafNode {
  kind: "doc";
  id: string;
  title: string;
  updatedAt: number;
  /** 同一篇文档被其他主题引用时显示「也属于」。 */
  alsoIn: Array<{ id: string; title: string }>;
}

export interface WikiTopicTreeNode {
  kind: "topic";
  id: string;
  title: string;
  updatedAt: number;
  pinned: boolean;
  position: number;
  /** 是否存在导航关系行（未放置主题为 false）。 */
  placed: boolean;
  locked: boolean;
  managedBy: string;
  /** 主题导语（可能为空；快照只做展示，不参与导航）。 */
  summary: string;
  /** 有效来源（已剔除自引、不存在与重复 id），保持声明顺序。 */
  sourceDocIds: string[];
  /** 有效来源总数（不等于本主题下展开的叶子数）。 */
  sourceCount: number;
  /** 本主题作为主位置展开的来源叶子（声明顺序）。 */
  children: WikiDocLeafNode[];
  /** 归入其他主题、因此不在本主题下展开的来源数。 */
  elsewhereCount: number;
}

export interface WikiIndexTreeNode {
  kind: "index";
  id: string;
  title: string;
  updatedAt: number;
  position: number;
  /** 是否存在导航关系行（未登记的正式索引默认作根，但还不能锁定 / 排序）。 */
  placed: boolean;
  locked: boolean;
  managedBy: string;
  children: Array<WikiIndexTreeNode | WikiTopicTreeNode>;
  /** 直接主题子节点数。 */
  directTopicCount: number;
  /** 全部后代主题去重数。 */
  recursiveTopicCount: number;
  /** 全部后代主题的有效来源去重数。 */
  recursiveDocCount: number;
}

export type WikiTreeNode = WikiIndexTreeNode | WikiTopicTreeNode;

export type WikiInvalidReason =
  | "missing-document"
  | "draft"
  | "not-node-kind"
  | "duplicate-node"
  | "cycle"
  | "orphan-parent"
  | "topic-parent";

export interface WikiInvalidNode {
  documentId: string;
  reason: WikiInvalidReason;
  parentId?: string | null;
}

export interface WikiNavigationStats {
  indexCount: number;
  /** 可见正式主题数（含未归入索引主题）。 */
  topicCount: number;
  unplacedTopicCount: number;
  /** 来源记录数：各主题有效 sourceCount 之和（同一文档可被多主题引用）。 */
  sourceRecords: number;
  /** 覆盖文档数：全部主题来源 documentId 去重。 */
  coveredDocs: number;
}

export interface WikiNavigationTree {
  roots: WikiIndexTreeNode[];
  /** 没有有效父索引的正式主题（虚拟分组，不是文档）。 */
  unplacedTopics: WikiTopicTreeNode[];
  nodeById: Map<string, WikiTreeNode>;
  /** documentId → 根到该节点（索引 / 主题 / 来源叶子）的 id 链。 */
  pathByDocId: Map<string, string[]>;
  currentPath: string[];
  invalidNodes: WikiInvalidNode[];
  stats: WikiNavigationStats;
}

/** 同级排序唯一口径：显式 position → 标题 → id。 */
export function compareWikiSiblings(
  a: { position: number; title: string; id: string },
  b: { position: number; title: string; id: string },
): number {
  return (
    a.position - b.position ||
    a.title.localeCompare(b.title, "zh") ||
    a.id.localeCompare(b.id)
  );
}

/**
 * 建树主入口。
 *
 * 输入应尽量完整：导航关系行全部传入（不做 `take` 截断），
 * `documents` 至少包含关系行指向的文档与全部正式索引 / 主题，
 * `sourceDocs` 只包含对 viewer 可见的正式普通文档。
 */
export function buildWikiIndexTree(input: BuildWikiIndexTreeInput): WikiNavigationTree {
  const docById = new Map(input.documents.map((doc) => [doc.id, doc]));
  const sourceById = new Map((input.sourceDocs ?? []).map((doc) => [doc.id, doc]));
  const rowByDoc = new Map<string, WikiNavigationRow>();
  const invalid: WikiInvalidNode[] = [];
  const excluded = new Set<string>();
  const degraded = new Set<string>();

  const markExcluded = (
    documentId: string,
    reason: WikiInvalidReason,
    parentId?: string | null,
  ): void => {
    if (excluded.has(documentId)) return;
    excluded.add(documentId);
    invalid.push({ documentId, reason, parentId });
  };

  const markDegraded = (
    documentId: string,
    reason: WikiInvalidReason,
    parentId?: string | null,
  ): void => {
    if (excluded.has(documentId) || degraded.has(documentId)) return;
    degraded.add(documentId);
    invalid.push({ documentId, reason, parentId });
  };

  // ── 1. 关系行校验：重复、缺失文档、草稿、非法类型 ──
  for (const row of input.rows) {
    if (rowByDoc.has(row.documentId)) {
      markExcluded(row.documentId, "duplicate-node", row.parentId);
      continue;
    }
    const doc = docById.get(row.documentId);
    // 快照是树的输出而非节点：残留关系行直接忽略，也不记成坏数据。
    if (doc && isIndexSnapshotDoc(doc)) continue;
    rowByDoc.set(row.documentId, row);
    if (!doc) markExcluded(row.documentId, "missing-document", row.parentId);
    else if (doc.inbox) markExcluded(row.documentId, "draft", row.parentId);
    else if (!isIndexDoc(doc) && !isTopicDoc(doc)) {
      markExcluded(row.documentId, "not-node-kind", row.parentId);
    }
  }

  // ── 2. 环检测：成环节点整组排除，其子节点随后上移 ──
  const visitState = new Map<string, 1 | 2>();
  for (const documentId of rowByDoc.keys()) {
    if (excluded.has(documentId) || visitState.get(documentId) === 2) continue;
    const stack: string[] = [];
    let current: string | null = documentId;
    while (current && !excluded.has(current)) {
      const state = visitState.get(current);
      if (state === 1) {
        const start = stack.indexOf(current);
        for (const id of stack.slice(start >= 0 ? start : 0)) {
          markExcluded(id, "cycle", rowByDoc.get(id)?.parentId ?? null);
        }
        break;
      }
      if (state === 2) break;
      visitState.set(current, 1);
      stack.push(current);
      current = rowByDoc.get(current)?.parentId ?? null;
    }
    for (const id of stack) visitState.set(id, 2);
  }

  // ── 3. 最近有效父索引：缺失 / 草稿 / 环 / 非索引父节点都向上穿越 ──
  const parentCache = new Map<string, string | null>();
  const resolveParentIndex = (documentId: string): string | null => {
    const cached = parentCache.get(documentId);
    if (cached !== undefined) return cached;

    let parentId = rowByDoc.get(documentId)?.parentId ?? null;
    const seen = new Set<string>();
    let resolved: string | null = null;
    while (parentId) {
      if (seen.has(parentId)) break; // 兜底：环已在第 2 步排除
      seen.add(parentId);

      const parentDoc = docById.get(parentId);
      const parentRow = rowByDoc.get(parentId);
      if (
        parentDoc &&
        !parentDoc.inbox &&
        !excluded.has(parentId) &&
        isIndexDoc(parentDoc) &&
        !isIndexSnapshotDoc(parentDoc)
      ) {
        resolved = parentId;
        break;
      }
      if (parentDoc && !parentDoc.inbox && isTopicDoc(parentDoc)) {
        // 主题只能是叶子：父主题不承载子节点，当前节点降级为根 / 未归入索引。
        markDegraded(documentId, "topic-parent", parentId);
        break;
      }
      if (parentRow) {
        parentId = parentRow.parentId;
        continue;
      }
      markDegraded(documentId, "orphan-parent", parentId);
      break;
    }
    parentCache.set(documentId, resolved);
    return resolved;
  };

  // ── 4. 节点对象：未登记的正式索引作根、未登记的主题进未归入索引 ──
  const indexNodeById = new Map<string, WikiIndexTreeNode>();
  const topicNodeById = new Map<string, WikiTopicTreeNode>();
  for (const doc of docById.values()) {
    if (doc.inbox || excluded.has(doc.id) || isIndexSnapshotDoc(doc)) continue;
    const row = rowByDoc.get(doc.id);
    const position = row?.position ?? 0;
    const structural = {
      placed: Boolean(row),
      locked: Boolean(row?.locked),
      managedBy: row?.managedBy ?? "backfill",
    };
    if (isIndexDoc(doc)) {
      indexNodeById.set(doc.id, {
        kind: "index",
        id: doc.id,
        title: doc.title,
        updatedAt: doc.updatedAt,
        position,
        ...structural,
        children: [],
        directTopicCount: 0,
        recursiveTopicCount: 0,
        recursiveDocCount: 0,
      });
    } else if (isTopicDoc(doc)) {
      topicNodeById.set(doc.id, {
        kind: "topic",
        id: doc.id,
        title: doc.title,
        updatedAt: doc.updatedAt,
        pinned: Boolean(doc.pinned),
        position,
        ...structural,
        summary: doc.summary?.trim() ?? "",
        sourceDocIds: [],
        sourceCount: 0,
        children: [],
        elsewhereCount: 0,
      });
    }
  }

  const roots: WikiIndexTreeNode[] = [];
  const unplacedTopics: WikiTopicTreeNode[] = [];
  for (const node of indexNodeById.values()) {
    const parentId = resolveParentIndex(node.id);
    const parent = parentId ? indexNodeById.get(parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  for (const node of topicNodeById.values()) {
    const parentId = resolveParentIndex(node.id);
    const parent = parentId ? indexNodeById.get(parentId) : undefined;
    if (parent) parent.children.push(node);
    else unplacedTopics.push(node);
  }

  roots.sort(compareWikiSiblings);
  for (const node of indexNodeById.values()) node.children.sort(compareWikiSiblings);
  unplacedTopics.sort(compareWikiSiblings);

  // ── 5. 来源展开：已放置主题先序优先，未放置主题按 id 稳定兜底 ──
  const placedTopicOrder: WikiTopicTreeNode[] = [];
  const walkPlaced = (nodes: readonly WikiTreeNode[]): void => {
    for (const node of nodes) {
      if (node.kind === "topic") placedTopicOrder.push(node);
      else walkPlaced(node.children);
    }
  };
  walkPlaced(roots);

  const assignmentOrder: WikiTopicTreeNode[] = [
    ...placedTopicOrder,
    ...[...unplacedTopics].sort((a, b) => a.id.localeCompare(b.id)),
  ];

  const refsBySource = new Map<string, Array<{ id: string; title: string }>>();
  for (const node of assignmentOrder) {
    const doc = docById.get(node.id);
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const raw of doc?.sourceDocIds ?? []) {
      if (raw === node.id || seen.has(raw) || !sourceById.has(raw)) continue;
      seen.add(raw);
      ids.push(raw);
    }
    node.sourceDocIds = ids;
    node.sourceCount = ids.length;
    for (const id of ids) {
      const refs = refsBySource.get(id) ?? [];
      refs.push({ id: node.id, title: node.title });
      refsBySource.set(id, refs);
    }
  }

  const primaryBySource = new Map<string, string>();
  for (const node of assignmentOrder) {
    for (const id of node.sourceDocIds) {
      if (primaryBySource.has(id)) continue;
      primaryBySource.set(id, node.id);
      const source = sourceById.get(id);
      if (!source) continue;
      node.children.push({
        kind: "doc",
        id,
        title: source.title,
        updatedAt: source.updatedAt,
        alsoIn: (refsBySource.get(id) ?? []).filter((ref) => ref.id !== node.id),
      });
    }
    node.elsewhereCount = Math.max(0, node.sourceCount - node.children.length);
  }

  // ── 6. 递归统计：只数后代主题及其有效来源，不用叶子展示数冒充 ──
  const aggregateIndex = (
    node: WikiIndexTreeNode,
  ): { topicIds: Set<string>; docIds: Set<string> } => {
    const topicIds = new Set<string>();
    const docIds = new Set<string>();
    let directTopics = 0;
    for (const child of node.children) {
      if (child.kind === "topic") {
        directTopics += 1;
        topicIds.add(child.id);
        for (const id of child.sourceDocIds) docIds.add(id);
      } else {
        const nested = aggregateIndex(child);
        for (const id of nested.topicIds) topicIds.add(id);
        for (const id of nested.docIds) docIds.add(id);
      }
    }
    node.directTopicCount = directTopics;
    node.recursiveTopicCount = topicIds.size;
    node.recursiveDocCount = docIds.size;
    return { topicIds, docIds };
  };
  for (const root of roots) aggregateIndex(root);

  // ── 7. 路径索引：索引 / 主题 / 来源叶子统一定位 ──
  const pathByDocId = new Map<string, string[]>();
  const nodeById = new Map<string, WikiTreeNode>();
  const walkPaths = (
    nodes: readonly WikiTreeNode[],
    parentPath: readonly string[],
  ): void => {
    for (const node of nodes) {
      const path = [...parentPath, node.id];
      pathByDocId.set(node.id, path);
      nodeById.set(node.id, node);
      if (node.kind === "index") {
        walkPaths(node.children, path);
      } else {
        for (const leaf of node.children) {
          if (!pathByDocId.has(leaf.id)) pathByDocId.set(leaf.id, [...path, leaf.id]);
        }
      }
    }
  };
  walkPaths(roots, []);
  for (const topic of unplacedTopics) {
    const path = [topic.id];
    pathByDocId.set(topic.id, path);
    nodeById.set(topic.id, topic);
    for (const leaf of topic.children) {
      if (!pathByDocId.has(leaf.id)) pathByDocId.set(leaf.id, [...path, leaf.id]);
    }
  }

  let sourceRecords = 0;
  const coveredDocs = new Set<string>();
  for (const node of assignmentOrder) {
    sourceRecords += node.sourceCount;
    for (const id of node.sourceDocIds) coveredDocs.add(id);
  }

  return {
    roots,
    unplacedTopics,
    nodeById,
    pathByDocId,
    currentPath: input.currentDocId ? (pathByDocId.get(input.currentDocId) ?? []) : [],
    invalidNodes: invalid,
    stats: {
      indexCount: indexNodeById.size,
      topicCount: topicNodeById.size,
      unplacedTopicCount: unplacedTopics.length,
      sourceRecords,
      coveredDocs: coveredDocs.size,
    },
  };
}

/* ------------------------------ 移动校验 ------------------------------ */

export type WikiMoveRejection =
  | "document-missing"
  | "draft"
  | "not-node-kind"
  | "parent-missing"
  | "parent-draft"
  | "parent-not-index"
  | "cross-owner"
  | "self-parent"
  | "cycle";

export type WikiMoveValidation =
  | { ok: true }
  | { ok: false; reason: WikiMoveRejection };

export interface ValidateWikiNodeMoveInput {
  rows: readonly WikiNavigationRow[];
  documents: readonly WikiNodeDocument[];
  documentId: string;
  parentId: string | null;
}

/**
 * 导航移动 / 放置校验（纯函数）。
 *
 * 写路径在事务内用同一份关系行与文档调用它，禁止页面或 API 各写一套
 * 「能不能挂上去」的判断。`parentId = null` 表示根索引或未归入索引。
 */
export function validateWikiNodeMove(
  input: ValidateWikiNodeMoveInput,
): WikiMoveValidation {
  const docById = new Map(input.documents.map((doc) => [doc.id, doc]));
  const doc = docById.get(input.documentId);
  if (!doc) return { ok: false, reason: "document-missing" };
  if (doc.inbox) return { ok: false, reason: "draft" };
  // 快照是自动生成的目录，不能成为可移动节点，也不能作为父索引。
  if (!isIndexDoc(doc) && !isTopicDoc(doc)) {
    return { ok: false, reason: "not-node-kind" };
  }
  if (isIndexSnapshotDoc(doc)) return { ok: false, reason: "not-node-kind" };
  if (input.parentId === null) return { ok: true };
  if (input.parentId === input.documentId) return { ok: false, reason: "self-parent" };

  const parent = docById.get(input.parentId);
  if (!parent) return { ok: false, reason: "parent-missing" };
  if (parent.inbox) return { ok: false, reason: "parent-draft" };
  if (!isIndexDoc(parent) || isIndexSnapshotDoc(parent)) {
    return { ok: false, reason: "parent-not-index" };
  }
  if (doc.ownerId && parent.ownerId && doc.ownerId !== parent.ownerId) {
    return { ok: false, reason: "cross-owner" };
  }

  // 目标父节点不能是被移动节点的后代：沿父链向上走，命中即环。
  const rowByDoc = new Map(input.rows.map((row) => [row.documentId, row]));
  const seen = new Set<string>();
  let current: string | null = input.parentId;
  while (current) {
    if (current === input.documentId) return { ok: false, reason: "cycle" };
    if (seen.has(current)) break; // 既有坏数据成环：由读模型降级，不阻塞本次校验
    seen.add(current);
    current = rowByDoc.get(current)?.parentId ?? null;
  }
  return { ok: true };
}
