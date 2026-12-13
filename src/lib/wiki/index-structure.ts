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
import { WIKI_STRUCTURE_PROPOSAL_LIMITS } from "./limits";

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

/* ------------------------------ 结构体检 ------------------------------ */

/**
 * 结构体检口径（方案 §七 L2：周期体检只读）。
 *
 * 这里只回答「看起来值得动手的地方」，不自动改任何结构：
 * 空索引给清理建议、同名索引给合并提示、未归入堆积给整理入口、
 * 根索引过多提示收拢（索引退化成文件树的风险，§十）。
 */
export const STRUCTURE_HEALTH = {
  /** 根索引超过这个数就提示收拢。 */
  maxRootIndexes: 8,
  /** 与提案口径一致：未归入达到这个数才提示整理。 */
  unplacedBacklogMin: WIKI_STRUCTURE_PROPOSAL_LIMITS.candidateMinTopics,
  /** 空索引最多逐条列几个（其余聚合成一条）。 */
  maxEmptyListed: 4,
  /** 同名索引最多逐条列几组。 */
  maxDuplicateListed: 3,
} as const;

export interface StructureHealthIssue {
  kind: "empty_index" | "duplicate_title" | "unplaced_backlog" | "root_spread";
  title: string;
  detail: string;
  /** 可定位的节点 id（点一下在树里选中）；聚合类问题没有。 */
  nodeId?: string;
}

/**
 * 纯函数：基于工作台视图产出体检建议（零 IO，页面每次加载即可重算）。
 * 返回空数组 = 结构健康。
 */
export function buildStructureHealth(view: WikiStructureView): StructureHealthIssue[] {
  const issues: StructureHealthIssue[] = [];
  const indexes = [...structureNodeMap(view).values()].filter(
    (node) => node.kind === "index",
  );

  const empties = indexes.filter((node) => node.totalCount === 0);
  for (const node of empties.slice(0, STRUCTURE_HEALTH.maxEmptyListed)) {
    issues.push({
      kind: "empty_index",
      title: `空索引「${node.title}」`,
      detail: "没有主题归属——可以移出结构，或把它的标题并进相近的索引。",
      nodeId: node.id,
    });
  }
  if (empties.length > STRUCTURE_HEALTH.maxEmptyListed) {
    issues.push({
      kind: "empty_index",
      title: `另有 ${empties.length - STRUCTURE_HEALTH.maxEmptyListed} 个空索引`,
      detail: "在树里筛选空索引后逐个处理即可。",
    });
  }

  const byTitle = new Map<string, StructureNode[]>();
  for (const node of indexes) {
    const key = node.title.replace(/\s+/g, " ").trim().toLowerCase();
    const list = byTitle.get(key) ?? [];
    list.push(node);
    byTitle.set(key, list);
  }
  const duplicateGroups = [...byTitle.values()].filter((group) => group.length > 1);
  for (const group of duplicateGroups.slice(0, STRUCTURE_HEALTH.maxDuplicateListed)) {
    issues.push({
      kind: "duplicate_title",
      title: `同名索引「${group[0].title}」×${group.length}`,
      detail: "同名索引会让人分不清层级——建议合并，或改成能区分的标题。",
      nodeId: group[0].id,
    });
  }
  if (duplicateGroups.length > STRUCTURE_HEALTH.maxDuplicateListed) {
    issues.push({
      kind: "duplicate_title",
      title: `另有 ${duplicateGroups.length - STRUCTURE_HEALTH.maxDuplicateListed} 组同名索引`,
      detail: "同名索引越少，自动归位与移动菜单越不容易选错。",
    });
  }

  if (view.stats.unplacedTopicCount >= STRUCTURE_HEALTH.unplacedBacklogMin) {
    issues.push({
      kind: "unplaced_backlog",
      title: `${view.stats.unplacedTopicCount} 个主题未归入`,
      detail: "可以用上方「整理未归入」，或让 AI 整理产出一条结构调整提案。",
    });
  }

  if (view.roots.length > STRUCTURE_HEALTH.maxRootIndexes) {
    issues.push({
      kind: "root_spread",
      title: `根索引 ${view.roots.length} 个`,
      detail: `超过 ${STRUCTURE_HEALTH.maxRootIndexes} 个容易退化成文件树——考虑收拢成更少的稳定栏目。`,
    });
  }

  return issues;
}
