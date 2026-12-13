/**
 * 索引结构工作台视图模型（docs/04-知识区与Wiki/索引树可视化维护与自动归位方案.md §五）。
 *
 * 纯函数、零 IO：输入仍是统一索引树 `WikiNavigationTree`，只投影出工作台需要的
 * 可编辑字段（父级 / 顺序 / 锁定 / 来源 / 统计）与「移动到…」的索引选项。
 *
 * 边界：
 *   - 不重新建树、不重新排序，顺序完全沿用统一树；
 *   - 不展开主题下的来源文档叶子：工作台维护的是索引 → 主题的结构；
 *   - 返回普通对象，可直接跨 RSC → 客户端组件边界传递。
 */

import type {
  WikiIndexTreeNode,
  WikiNavigationTree,
  WikiTopicTreeNode,
} from "./index-tree";

export interface StructureNode {
  id: string;
  title: string;
  kind: "index" | "topic";
  parentId: string | null;
  position: number;
  /** 是否有导航关系行：未放置主题、未登记的索引为 false。 */
  placed: boolean;
  locked: boolean;
  managedBy: string;
  /** 索引：直属主题数；主题：有效来源数。 */
  count: number;
  /** 索引：全部后代主题数；主题：有效来源数。 */
  totalCount: number;
  children: StructureNode[];
}

export interface StructureIndexOption {
  id: string;
  title: string;
  depth: number;
  /** 根到该索引的标题链，用于在「移动到…」里区分同名索引。 */
  path: string;
}

export interface WikiStructureView {
  roots: StructureNode[];
  unplaced: StructureNode[];
  /** 深度优先的索引列表（含嵌套），供移动目标选择。 */
  indexOptions: StructureIndexOption[];
  /** 节点 → 根到自身的标题链。 */
  pathById: Record<string, string[]>;
  stats: {
    indexCount: number;
    topicCount: number;
    unplacedTopicCount: number;
  };
}

/**
 * 统一树 → 工作台视图。
 *
 * `indexOptions` 用先序展开：父索引永远排在子索引之前，移动菜单里能直接看出层级。
 */
export function buildWikiStructureView(
  tree: WikiNavigationTree,
): WikiStructureView {
  const titleById = new Map<string, string>();
  for (const node of tree.nodeById.values()) titleById.set(node.id, node.title);

  const pathById: Record<string, string[]> = {};
  const indexOptions: StructureIndexOption[] = [];

  const project = (
    node: WikiIndexTreeNode | WikiTopicTreeNode,
    parentId: string | null,
    parentPath: readonly string[],
  ): StructureNode => {
    const pathIds = [...parentPath, node.id];
    pathById[node.id] = pathIds.map((id) => titleById.get(id) ?? node.title);

    if (node.kind === "index") {
      indexOptions.push({
        id: node.id,
        title: node.title,
        depth: parentPath.length,
        path: pathById[node.id].join(" / "),
      });
      return {
        id: node.id,
        title: node.title,
        kind: "index",
        parentId,
        position: node.position,
        placed: node.placed,
        locked: node.locked,
        managedBy: node.managedBy,
        count: node.directTopicCount,
        totalCount: node.recursiveTopicCount,
        children: node.children.map((child) =>
          project(child, node.id, pathIds),
        ),
      };
    }

    return {
      id: node.id,
      title: node.title,
      kind: "topic",
      parentId,
      position: node.position,
      placed: node.placed,
      locked: node.locked,
      managedBy: node.managedBy,
      count: node.sourceCount,
      totalCount: node.sourceCount,
      children: [],
    };
  };

  const roots = tree.roots.map((node) => project(node, null, []));
  const unplaced = tree.unplacedTopics.map((node) => project(node, null, []));

  return {
    roots,
    unplaced,
    indexOptions,
    pathById,
    stats: {
      indexCount: tree.stats.indexCount,
      topicCount: tree.stats.topicCount,
      unplacedTopicCount: tree.stats.unplacedTopicCount,
    },
  };
}

/** 可序列化的扁平索引：客户端用于查找父级 / 子孙 / 兄弟。 */
export function structureNodeMap(
  view: WikiStructureView,
): Map<string, StructureNode> {
  const map = new Map<string, StructureNode>();
  const walk = (nodes: readonly StructureNode[]): void => {
    for (const node of nodes) {
      map.set(node.id, node);
      if (node.kind === "index") walk(node.children);
    }
  };
  walk(view.roots);
  walk(view.unplaced);
  return map;
}

/**
 * 同级兄弟（含自己），顺序与统一树一致。
 *
 * 未放置主题没有导航行，排序接口不适用；调用方应先检查 `placed`。
 */
export function structureSiblings(
  view: WikiStructureView,
  nodeId: string,
  map: Map<string, StructureNode> = structureNodeMap(view),
): StructureNode[] {
  const node = map.get(nodeId);
  if (!node) return [];
  if (node.parentId === null) {
    return node.kind === "index" ? view.roots : view.unplaced;
  }
  const parent = map.get(node.parentId);
  return parent?.kind === "index" ? parent.children : [];
}

/** 目标是否在被拖动节点的子树里（用于客户端提前拦掉明显非法的拖拽落点）。 */
export function isStructureDescendant(
  nodeId: string,
  ancestorId: string,
  map: Map<string, StructureNode>,
): boolean {
  let current = map.get(nodeId)?.parentId ?? null;
  const seen = new Set<string>();
  while (current) {
    if (current === ancestorId) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    current = map.get(current)?.parentId ?? null;
  }
  return false;
}
