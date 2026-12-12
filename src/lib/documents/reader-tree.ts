/**
 * 阅读左栏「知识树」投影（docs/04-知识区与Wiki/Wiki统一索引树方案.md §八）。
 *
 * 唯一事实源是统一索引树 `WikiNavigationTree`：
 *   - 索引 → 子索引 / 主题 → 主题来源文档；
 *   - 主题来源仍由 `sourceDocIds` 展开，主展开位置按显式树先序决定；
 *   - 当前路径、上一篇 / 下一篇与「也属于」全部来自同一棵树，
 *     不再按标签交集 / 置顶 / 更新时间重新选主归属。
 *
 * 纯函数、无 IO：页面 RSC 取数后调用，测试直接喂树对象。
 */

import { isIndexDoc, isTopicDoc } from "@/lib/documents/taxonomy";
import type {
  WikiDocLeafNode,
  WikiIndexTreeNode,
  WikiNavigationTree,
  WikiTopicTreeNode,
} from "@/lib/wiki/index-tree";

export interface ReaderTopicRef {
  id: string;
  title: string;
}

export interface ReaderTreeDocNode {
  kind: "doc";
  id: string;
  title: string;
  updatedAt: number;
  /** 同一篇文档被其他主题引用时，显示「也属于」。 */
  alsoIn: ReaderTopicRef[];
}

export interface ReaderTreeTopicNode {
  kind: "topic";
  id: string;
  title: string;
  updatedAt: number;
  pinned: boolean;
  /** 主题声明的有效来源总数（只在主归属主题下展开）。 */
  sourceCount: number;
  children: ReaderTreeDocNode[];
  /** 归属其他主题、因此不在本主题下展开的来源数。 */
  elsewhereCount: number;
}

export interface ReaderTreeIndexNode {
  kind: "index";
  id: string;
  title: string;
  updatedAt: number;
  /** 全部后代主题去重数，用于折叠态显示。 */
  topicCount: number;
  children: Array<ReaderTreeIndexNode | ReaderTreeTopicNode>;
}

export interface ReaderTreeNeighbor {
  id: string;
  title: string;
  updatedAt: number;
  kind: "index" | "topic" | "doc";
}

export interface ReaderTreeIndexCrumb {
  id: string;
  title: string;
}

export interface ReaderTree {
  /** 根索引；索引可以嵌套，主题只能是叶子。 */
  roots: ReaderTreeIndexNode[];
  /** 没有有效父索引的正式主题（虚拟分组，不是文档）。 */
  unplacedTopics: ReaderTreeTopicNode[];
  topicCount: number;
  /** 根 → 当前节点的 id 链，供 UI 自动展开。 */
  currentPath: string[];
  /** 当前路径上的索引面包屑（不含当前文档自身）。 */
  currentIndexTrail: ReaderTreeIndexCrumb[];
  currentTopicId?: string;
  currentTopicTitle?: string;
  /**
   * 当前文档是索引页时的树节点（正文外直接子节点目录用）。
   * 主题页 / 普通文档为 undefined；草稿索引也不在可见树里。
   */
  currentIndex?: ReaderTreeIndexNode;
  /** 当前文档（普通文档）所属的其他主题。 */
  alsoIn: ReaderTopicRef[];
  /** 当前普通文档没有归入任何主题；索引页 / 主题页不会标记为未归档。 */
  unfiled: boolean;
  /** 同一层级内的上一篇 / 下一篇。 */
  prev?: ReaderTreeNeighbor;
  next?: ReaderTreeNeighbor;
}

export interface ReaderTreeCurrentDoc {
  id: string;
  docKind: string;
  inbox: boolean;
}

function projectDoc(node: WikiDocLeafNode): ReaderTreeDocNode {
  return {
    kind: "doc",
    id: node.id,
    title: node.title,
    updatedAt: node.updatedAt,
    alsoIn: node.alsoIn,
  };
}

function projectTopic(node: WikiTopicTreeNode): ReaderTreeTopicNode {
  return {
    kind: "topic",
    id: node.id,
    title: node.title,
    updatedAt: node.updatedAt,
    pinned: node.pinned,
    sourceCount: node.sourceCount,
    children: node.children.map(projectDoc),
    elsewhereCount: node.elsewhereCount,
  };
}

function projectIndex(node: WikiIndexTreeNode): ReaderTreeIndexNode {
  return {
    kind: "index",
    id: node.id,
    title: node.title,
    updatedAt: node.updatedAt,
    topicCount: node.recursiveTopicCount,
    children: node.children.map((child) =>
      child.kind === "index" ? projectIndex(child) : projectTopic(child),
    ),
  };
}

function neighborOf(
  node: WikiIndexTreeNode | WikiTopicTreeNode | WikiDocLeafNode,
): ReaderTreeNeighbor {
  return {
    id: node.id,
    title: node.title,
    updatedAt: node.updatedAt,
    kind: node.kind,
  };
}

/**
 * 把统一索引树投影成阅读左栏结构。
 *
 * 不重新排序、不重新选主归属：`currentPath`、兄弟顺序与来源展开位置
 * 都直接复用 `buildWikiIndexTree` 的结果。
 */
export function buildReaderTree(
  navigation: WikiNavigationTree,
  current: ReaderTreeCurrentDoc,
): ReaderTree {
  const roots = navigation.roots.map(projectIndex);
  const unplacedTopics = navigation.unplacedTopics.map(projectTopic);
  const currentPath = navigation.currentPath;

  // 同层兄弟表：索引 / 主题 / 文档都按树的显式顺序取上一篇 / 下一篇。
  const siblingsById = new Map<
    string,
    Array<WikiIndexTreeNode | WikiTopicTreeNode | WikiDocLeafNode>
  >();
  const registerSiblings = (
    nodes: Array<WikiIndexTreeNode | WikiTopicTreeNode | WikiDocLeafNode>,
  ): void => {
    for (const node of nodes) siblingsById.set(node.id, nodes);
    for (const node of nodes) {
      if (node.kind === "index" || node.kind === "topic") {
        registerSiblings(node.children);
      }
    }
  };
  registerSiblings(navigation.roots);
  registerSiblings(navigation.unplacedTopics);

  const currentNode = navigation.nodeById.get(current.id);
  const parentId =
    currentPath.length >= 2 ? currentPath[currentPath.length - 2] : undefined;
  const parentNode = parentId ? navigation.nodeById.get(parentId) : undefined;

  const currentTopic =
    currentNode?.kind === "topic"
      ? currentNode
      : parentNode?.kind === "topic"
        ? parentNode
        : undefined;

  let alsoIn: ReaderTopicRef[] = [];
  if (parentNode?.kind === "topic") {
    const leaf = parentNode.children.find((node) => node.id === current.id);
    if (leaf) alsoIn = leaf.alsoIn;
  }

  const currentIndex =
    currentNode?.kind === "index" ? projectIndex(currentNode) : undefined;

  const currentIndexTrail = currentPath.flatMap((id) => {
    if (id === current.id) return [];
    const node = navigation.nodeById.get(id);
    return node?.kind === "index" ? [{ id: node.id, title: node.title }] : [];
  });

  const siblings = siblingsById.get(current.id) ?? [];
  const siblingIndex = siblings.findIndex((node) => node.id === current.id);
  const prev =
    siblingIndex > 0 ? neighborOf(siblings[siblingIndex - 1]) : undefined;
  const next =
    siblingIndex >= 0 && siblingIndex < siblings.length - 1
      ? neighborOf(siblings[siblingIndex + 1])
      : undefined;

  const isDerivedKind = isIndexDoc(current) || isTopicDoc(current);
  const unfiled =
    !isDerivedKind &&
    !current.inbox &&
    currentPath.length === 0 &&
    !currentTopic;

  return {
    roots,
    unplacedTopics,
    topicCount: navigation.stats.topicCount,
    currentPath,
    currentIndexTrail,
    currentTopicId: currentTopic?.id,
    currentTopicTitle: currentTopic?.title,
    currentIndex,
    alsoIn,
    unfiled,
    prev,
    next,
  };
}
