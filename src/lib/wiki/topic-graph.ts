/**
 * 分层知识图谱（docs/04-知识区与Wiki/主题视图与分层知识图谱方案.md §五）。
 *
 * 目标：默认先看到"主题"这一层，文档作为主题下的卫星；文档之间的四类边
 * （引用 / 标签 / 相似 / 双链）默认不画，避免图重新变成文档毛球。
 *
 * 输入直接复用 `buildTopicIndex` 的输出（与 Wiki 首页同一口径），因此
 * "首页说 5 篇、图谱说 6 篇"不会发生。纯函数不碰 prisma。
 */

import type { GraphLink, GraphNode } from "./graph";
import type { WikiIndexTreeNode, WikiNavigationTree } from "./index-tree";
import { documentTopicTags, type TopicDocInput, type TopicIndex } from "./topics";

/** 文档节点上限：与文档平铺图同规模（WebGL 500 节点 60fps 无压力）。 */
export const DOC_NODE_LIMIT = 500;
/** 未归档虚拟节点最多列多少篇文档。 */
export const UNFILED_DOC_LIMIT = 60;
/** 每个主题最多连出几条主题-主题边（防止主题层变成新的毛球）。 */
export const TOPIC_EDGE_LIMIT = 3;

export interface TopicGraphInput {
  index: TopicIndex;
  /** 全部正式普通文档（带标签与更新时间）。 */
  docs: TopicDocInput[];
  /** 正式索引页。 */
  indexes: Array<{ id: string; title: string; summary: string }>;
  /** 主题页之间的 [[双链]]（方向 source→target）。 */
  topicLinks?: Array<{ sourceId: string; targetId: string }>;
  /** 文档层四类边（只有 include=doc-links 时才传）。 */
  docLinks?: GraphLink[];
  /**
   * 统一索引树：提供后画 index-parent 层级边（父索引 → 子索引 / 主题）。
   * 缺失时退化为只有成员边与横向边，不影响其它口径。
   */
  navigation?: WikiNavigationTree;
}

export interface TopicGraphResponse {
  view: "topics";
  nodes: GraphNode[];
  links: GraphLink[];
  stats: {
    topics: number;
    docs: number;
    pending: number;
    unfiled: number;
    links: number;
  };
}

function pairKey(a: string, b: string, type: string): string {
  return `${type}|${[a, b].sort().join("|")}`;
}

export function buildTopicGraph(input: TopicGraphInput): TopicGraphResponse {
  const { index, docs, indexes, topicLinks = [], docLinks = [] } = input;
  const cards = index.topics;
  const cardById = new Map(cards.map((card) => [card.id, card]));
  const nodes: GraphNode[] = [];
  const links: GraphLink[] = [];
  const seenLinks = new Set<string>();

  const pushLink = (link: GraphLink) => {
    const key =
      link.layer === "doc"
        ? `${link.type}|${link.source}|${link.target}`
        : pairKey(link.source, link.target, link.type);
    if (seenLinks.has(key)) return;
    seenLinks.add(key);
    links.push(link);
  };

  // ── 主题层：主题页 / 索引页 / 待编译 / 未归档 ──
  for (const card of cards) {
    nodes.push({
      id: card.id,
      title: card.title,
      kind: "topic",
      layer: "topic",
      summary: card.lead,
      docCount: card.sourceCount,
      tag: card.tags[0],
    });
  }
  for (const doc of indexes) {
    nodes.push({
      id: doc.id,
      title: doc.title,
      kind: "index",
      layer: "topic",
      summary: doc.summary,
    });
  }
  for (const pending of index.pending) {
    nodes.push({
      id: `pending:${pending.tag}`,
      title: pending.tag,
      kind: "pending",
      layer: "topic",
      summary: `待编译主题：${pending.docCount} 篇同主题文档`,
      docCount: pending.docCount,
      tag: pending.tag,
      docIds: pending.docIds,
    });
  }
  const unfiled = index.unfiled.slice(0, UNFILED_DOC_LIMIT);
  if (unfiled.length > 0) {
    nodes.push({
      id: "unfiled",
      title: "未归档",
      kind: "unfiled",
      layer: "topic",
      summary: "还没有被任何主题覆盖的正式文档",
      docCount: index.stats.unfiledCount,
      docIds: unfiled.map((doc) => doc.id),
    });
  }

  // ── 文档层：强/弱归属到主题，或未归档 ──
  const strongTopicsByDoc = new Map<string, string[]>();
  for (const card of cards) {
    for (const docId of card.sourceDocIds) {
      const list = strongTopicsByDoc.get(docId) ?? [];
      list.push(card.id);
      strongTopicsByDoc.set(docId, list);
    }
  }
  const unfiledIds = new Set(unfiled.map((doc) => doc.id));
  const docNodeIds = new Set<string>();
  const weakPairs: Array<{ topicId: string; docId: string }> = [];
  let docCount = 0;

  for (const doc of docs) {
    if (docCount >= DOC_NODE_LIMIT) break;
    const strong = strongTopicsByDoc.get(doc.id) ?? [];
    const docTags = documentTopicTags(doc);
    const weak = cards
      .filter(
        (card) => !strong.includes(card.id) && card.tags.some((tag) => docTags.includes(tag)),
      )
      .map((card) => card.id);
    if (strong.length === 0 && weak.length === 0 && !unfiledIds.has(doc.id)) continue;

    nodes.push({
      id: doc.id,
      title: doc.title,
      kind: "doc",
      layer: "doc",
      summary: doc.summary,
      topicIds: [...strong, ...weak],
    });
    docNodeIds.add(doc.id);
    docCount += 1;
    for (const topicId of weak) weakPairs.push({ topicId, docId: doc.id });
  }

  // ── 成员边：同一对主题-文档只画强边（强归属优先）──
  for (const card of cards) {
    for (const docId of card.sourceDocIds) {
      if (!docNodeIds.has(docId)) continue;
      pushLink({
        source: card.id,
        target: docId,
        type: "member-strong",
        layer: "topic",
      });
    }
  }
  for (const pair of weakPairs) {
    pushLink({
      source: pair.topicId,
      target: pair.docId,
      type: "member-weak",
      layer: "topic",
    });
  }
  const unfiledNode = nodes.find((node) => node.kind === "unfiled");
  if (unfiledNode) {
    for (const docId of unfiledNode.docIds ?? []) {
      if (docNodeIds.has(docId)) {
        pushLink({
          source: unfiledNode.id,
          target: docId,
          type: "unfiled-member",
          layer: "topic",
        });
      }
    }
  }

  // ── 主题-主题边：双链 → 共享来源 → 共享标签；每个主题最多 3 条 ──
  const topicDegree = new Map<string, number>();
  const connectedPairs = new Set<string>();
  const tryTopicEdge = (a: string, b: string, type: GraphLink["type"]) => {
    if (a === b || !cardById.has(a) || !cardById.has(b)) return;
    const key = [a, b].sort().join("|");
    if (connectedPairs.has(key)) return;
    if ((topicDegree.get(a) ?? 0) >= TOPIC_EDGE_LIMIT) return;
    if ((topicDegree.get(b) ?? 0) >= TOPIC_EDGE_LIMIT) return;
    connectedPairs.add(key);
    topicDegree.set(a, (topicDegree.get(a) ?? 0) + 1);
    topicDegree.set(b, (topicDegree.get(b) ?? 0) + 1);
    pushLink({ source: a, target: b, type, layer: "cross" });
  };

  for (const link of topicLinks) tryTopicEdge(link.sourceId, link.targetId, "topic-link");

  // 共享来源比例 ≥ 0.2
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i];
      const b = cards[j];
      if (a.sourceDocIds.length === 0 || b.sourceDocIds.length === 0) continue;
      const setB = new Set(b.sourceDocIds);
      const shared = a.sourceDocIds.filter((id) => setB.has(id)).length;
      const ratio = shared / Math.min(a.sourceDocIds.length, b.sourceDocIds.length);
      if (ratio >= 0.2) tryTopicEdge(a.id, b.id, "topic-shared-source");
    }
  }

  // 共享主题标签（已被双链/共享来源连上的不再重复）
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i];
      const b = cards[j];
      const setB = new Set(b.tags);
      if (a.tags.some((tag) => setB.has(tag))) {
        tryTopicEdge(a.id, b.id, "topic-shared-tag");
      }
    }
  }

  // ── 索引层级边：父索引 → 子索引 / 主题（统一索引树）──
  // 与横向主题边、成员边分开成 layer=hierarchy：层级是导航结构，
  // 不代表「正文引用了子主题」。两端都必须在图节点集里，避免悬空线。
  const graphNodeIds = new Set(nodes.map((node) => node.id));
  const pushHierarchy = (parent: WikiIndexTreeNode): void => {
    for (const child of parent.children) {
      if (graphNodeIds.has(parent.id) && graphNodeIds.has(child.id)) {
        pushLink({
          source: parent.id,
          target: child.id,
          type: "index-parent",
          layer: "hierarchy",
        });
      }
      if (child.kind === "index") pushHierarchy(child);
    }
  };
  for (const root of input.navigation?.roots ?? []) pushHierarchy(root);

  // ── 可选的文档间边（「显示文档间关联」开关）──
  for (const link of docLinks) {
    if (!docNodeIds.has(link.source) || !docNodeIds.has(link.target)) continue;
    if (link.type !== "cite" && link.type !== "tag" && link.type !== "similar" && link.type !== "link") {
      continue;
    }
    pushLink({ ...link, layer: "doc" });
  }

  return {
    view: "topics",
    nodes,
    links,
    stats: {
      topics: cards.length,
      docs: docCount,
      pending: index.pending.length,
      unfiled: index.stats.unfiledCount,
      links: links.length,
    },
  };
}
