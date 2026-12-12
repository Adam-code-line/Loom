/**
 * 分层知识图谱回归（docs/04-知识区与Wiki/主题视图与分层知识图谱方案.md §五）。
 *
 *   npx vitest run verify/wiki-topic-graph.test.ts
 *
 * 锁住三件事：主题层节点（含派生虚拟节点）从真实数据来、文档默认只连主题、
 * 文档间边必须显式开关才出现。任何一条变了，图上"这条线凭什么存在"就说不清。
 */
import { describe, expect, it } from "vitest";

import {
  buildTopicIndex,
  type TopicDocInput,
  type TopicIndexInput,
  type TopicPageInput,
} from "../src/lib/wiki/topics";
import {
  buildTopicGraph,
  DOC_NODE_LIMIT,
  TOPIC_EDGE_LIMIT,
} from "../src/lib/wiki/topic-graph";
import { buildWikiIndexTree } from "../src/lib/wiki/index-tree";
import { INDEX_DOC_KIND, TOPIC_DOC_KIND } from "../src/lib/documents/taxonomy";

const doc = (partial: Partial<TopicDocInput> & { id: string }): TopicDocInput => ({
  title: `文档${partial.id}`,
  summary: "",
  docKind: "note",
  inbox: false,
  folderId: null,
  pinned: false,
  tags: [],
  aiTags: [],
  sourceDocIds: [],
  updatedAt: 0,
  ...partial,
});

const topic = (partial: Partial<TopicPageInput> & { id: string }): TopicPageInput => ({
  ...doc(partial),
  docKind: "synthesis",
  ...partial,
});

function indexOf(overrides: Partial<TopicIndexInput>) {
  return buildTopicIndex({
    docs: [],
    syntheses: [],
    indexes: [],
    folders: [],
    existingDocIds: new Set(),
    ...overrides,
  });
}

describe("主题层与文档层节点", () => {
  it("主题页、索引页、文档各归其层", () => {
    const docs = [doc({ id: "a" })];
    const syntheses = [topic({ id: "s", sourceDocIds: ["a"] })];
    const index = indexOf({
      docs,
      syntheses,
      indexes: [doc({ id: "idx", docKind: "index" })],
      existingDocIds: new Set(["a", "s", "idx"]),
    });
    const graph = buildTopicGraph({
      index,
      docs,
      indexes: [{ id: "idx", title: "索引", summary: "" }],
    });
    const topicNode = graph.nodes.find((node) => node.id === "s");
    const docNode = graph.nodes.find((node) => node.id === "a");
    const indexNode = graph.nodes.find((node) => node.id === "idx");
    expect(topicNode).toMatchObject({ kind: "topic", layer: "topic" });
    expect(docNode).toMatchObject({ kind: "doc", layer: "doc" });
    expect(indexNode).toMatchObject({ kind: "index", layer: "topic" });
    expect(graph.stats).toMatchObject({ topics: 1, docs: 1, links: 1 });
  });

  it("来源文档走强边，同标签文档走弱边，同一对不重复画", () => {
    const docs = [
      doc({ id: "a", tags: ["产品"] }),
      doc({ id: "b", tags: ["产品"] }),
    ];
    const syntheses = [topic({ id: "s", tags: ["产品"], sourceDocIds: ["a"] })];
    const index = indexOf({
      docs,
      syntheses,
      existingDocIds: new Set(["a", "b", "s"]),
    });
    const graph = buildTopicGraph({ index, docs, indexes: [] });
    const strong = graph.links.filter((link) => link.type === "member-strong");
    const weak = graph.links.filter((link) => link.type === "member-weak");
    expect(strong).toHaveLength(1);
    expect(strong[0]).toMatchObject({ source: "s", target: "a" });
    expect(weak.some((link) => link.target === "b")).toBe(true);
    expect(weak.some((link) => link.target === "a")).toBe(false);
  });

  it("待编译与未归档是虚线派生的虚拟节点，带文档数", () => {
    const docs = ["x", "y", "z"].map((id) => doc({ id, tags: ["设计"] }));
    const index = indexOf({ docs, existingDocIds: new Set(docs.map((d) => d.id)) });
    const graph = buildTopicGraph({ index, docs, indexes: [] });
    const pending = graph.nodes.find((node) => node.kind === "pending");
    const unfiled = graph.nodes.find((node) => node.kind === "unfiled");
    expect(pending).toMatchObject({ tag: "设计", docCount: 3 });
    expect(unfiled).toMatchObject({ kind: "unfiled", docCount: 3 });
    expect(graph.links.filter((link) => link.type === "unfiled-member")).toHaveLength(3);
    expect(graph.stats.pending).toBe(1);
    expect(graph.stats.unfiled).toBe(3);
  });
});

describe("主题-主题边", () => {
  it("双链、共享来源、共享标签各归其类型，且每个主题最多 3 条", () => {
    const docs = ["a", "b", "c", "d", "e"].map((id) => doc({ id }));
    const syntheses = [
      topic({ id: "s1", tags: ["产品"], sourceDocIds: ["a", "b"] }),
      topic({ id: "s2", tags: ["产品"], sourceDocIds: ["a"] }),
      topic({ id: "s3", tags: ["技术"], sourceDocIds: ["a"] }),
      topic({ id: "s4", tags: ["会议"], sourceDocIds: ["c"] }),
      topic({ id: "s5", tags: ["其他"], sourceDocIds: ["c"] }),
      // 共享标签但来源不相交：用于验证 topic-shared-tag 单独成边。
      topic({ id: "s6", tags: ["设计"], sourceDocIds: ["d"] }),
      topic({ id: "s7", tags: ["设计"], sourceDocIds: ["e"] }),
    ];
    const index = indexOf({
      docs,
      syntheses,
      existingDocIds: new Set(["a", "b", "c", "d", "e", ...syntheses.map((s) => s.id)]),
    });
    const graph = buildTopicGraph({
      index,
      docs,
      indexes: [],
      topicLinks: [{ sourceId: "s1", targetId: "s3" }],
    });
    expect(graph.links.some((link) => link.type === "topic-link")).toBe(true);
    expect(graph.links.some((link) => link.type === "topic-shared-source")).toBe(true);
    expect(graph.links.some((link) => link.type === "topic-shared-tag")).toBe(true);

    const degree = new Map<string, number>();
    for (const link of graph.links) {
      if (link.layer !== "cross") continue;
      degree.set(link.source, (degree.get(link.source) ?? 0) + 1);
      degree.set(link.target, (degree.get(link.target) ?? 0) + 1);
    }
    for (const value of degree.values()) {
      expect(value).toBeLessThanOrEqual(TOPIC_EDGE_LIMIT);
    }
  });
});

describe("文档间边与规模", () => {
  it("默认不带文档间边；显式传入时只保留两端都在文档节点集内的边", () => {
    const docs = [doc({ id: "a" }), doc({ id: "b" })];
    const syntheses = [topic({ id: "s", sourceDocIds: ["a", "b"] })];
    const index = indexOf({
      docs,
      syntheses,
      existingDocIds: new Set(["a", "b", "s"]),
    });

    const plain = buildTopicGraph({ index, docs, indexes: [] });
    expect(plain.links.some((link) => link.layer === "doc")).toBe(false);

    const withLinks = buildTopicGraph({
      index,
      docs,
      indexes: [],
      docLinks: [
        { source: "a", target: "b", type: "tag" },
        { source: "a", target: "gone", type: "cite" },
      ],
    });
    const docEdges = withLinks.links.filter((link) => link.layer === "doc");
    expect(docEdges).toHaveLength(1);
    expect(docEdges[0]).toMatchObject({ source: "a", target: "b", type: "tag" });
  });

  it("文档节点有上限（防止大库一次画爆）", () => {
    expect(DOC_NODE_LIMIT).toBeGreaterThan(0);
    expect(DOC_NODE_LIMIT).toBeLessThanOrEqual(1000);
  });
});

describe("索引层级边", () => {
  const navigation = buildWikiIndexTree({
    rows: [
      { documentId: "idx", parentId: null, position: 0 },
      { documentId: "sub", parentId: "idx", position: 1 },
      { documentId: "s", parentId: "idx", position: 0 },
    ],
    documents: [
      {
        id: "idx",
        title: "索引",
        docKind: INDEX_DOC_KIND,
        inbox: false,
        updatedAt: 0,
      },
      {
        id: "sub",
        title: "子索引",
        docKind: INDEX_DOC_KIND,
        inbox: false,
        updatedAt: 0,
      },
      {
        id: "s",
        title: "主题",
        docKind: TOPIC_DOC_KIND,
        inbox: false,
        updatedAt: 0,
        sourceDocIds: ["a"],
      },
    ],
    sourceDocs: [{ id: "a", title: "A", updatedAt: 0 }],
  });

  it("父索引 → 子索引 / 主题是独立的 hierarchy 边，不混进横向主题边", () => {
    const docs = [doc({ id: "a" })];
    const syntheses = [topic({ id: "s", sourceDocIds: ["a"] })];
    const index = indexOf({
      docs,
      syntheses,
      indexes: [
        doc({ id: "idx", docKind: INDEX_DOC_KIND }),
        doc({ id: "sub", docKind: INDEX_DOC_KIND }),
      ],
      existingDocIds: new Set(["a", "s", "idx", "sub"]),
    });

    const graph = buildTopicGraph({
      index,
      docs,
      indexes: [
        { id: "idx", title: "索引", summary: "" },
        { id: "sub", title: "子索引", summary: "" },
      ],
      navigation,
    });

    const hierarchy = graph.links.filter((link) => link.layer === "hierarchy");
    expect(hierarchy).toEqual([
      { source: "idx", target: "s", type: "index-parent", layer: "hierarchy" },
      { source: "idx", target: "sub", type: "index-parent", layer: "hierarchy" },
    ]);
    expect(graph.links.some((link) => link.layer === "cross")).toBe(false);
    // 成员边仍只表示主题来源，不被层级边替代。
    expect(
      graph.links.filter((link) => link.type === "member-strong"),
    ).toEqual([{ source: "s", target: "a", type: "member-strong", layer: "topic" }]);
  });

  it("索引节点不在图谱节点集时不画悬空层级线", () => {
    const docs = [doc({ id: "a" })];
    const syntheses = [topic({ id: "s", sourceDocIds: ["a"] })];
    const index = indexOf({
      docs,
      syntheses,
      existingDocIds: new Set(["a", "s"]),
    });

    const graph = buildTopicGraph({ index, docs, indexes: [], navigation });
    expect(graph.links.some((link) => link.type === "index-parent")).toBe(false);
  });

  it("不传统一树时保持旧输出（无层级边）", () => {
    const docs = [doc({ id: "a" })];
    const syntheses = [topic({ id: "s", sourceDocIds: ["a"] })];
    const index = indexOf({
      docs,
      syntheses,
      existingDocIds: new Set(["a", "s"]),
    });

    const graph = buildTopicGraph({ index, docs, indexes: [] });
    expect(graph.links.some((link) => link.layer === "hierarchy")).toBe(false);
  });
});
