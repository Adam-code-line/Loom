/**
 * 知识图谱数据层回归（智库可感知方案 阶段二）。
 *
 *   npx vitest run verify/wiki-graph.test.ts
 *
 * 图谱的"炫酷"建立在边的真实性上（方案 §1.2 红线）：这里锁三种边的
 * 派生规则与去重、孤儿引用的静默丢弃、语义阈值行为——任何一条变了，
 * 图谱上"这条线凭什么存在"就说不清了。
 */
import { describe, expect, it } from "vitest";

import {
  buildWikiGraph,
  GRAPH_SIMILAR_THRESHOLD,
  type GraphDocInput,
  type GraphLink,
} from "../src/lib/wiki/graph";

const doc = (partial: Partial<GraphDocInput> & { id: string }): GraphDocInput => ({
  title: `文档${partial.id}`,
  summary: "",
  docKind: "",
  inbox: false,
  ...partial,
});

/** 方向无关的边查找。 */
function linkOf(links: GraphLink[], type: string, a: string, b: string): GraphLink | undefined {
  return links.find(
    (l) =>
      l.type === type &&
      ((l.source === a && l.target === b) || (l.source === b && l.target === a)),
  );
}

describe("引用边（cite）", () => {
  it("sourceDocIds 指向存在的文档才画线；孤儿引用静默丢弃", () => {
    const g = buildWikiGraph([
      doc({ id: "a", sourceDocIds: ["b", "gone", "a"] }),
      doc({ id: "b" }),
    ]);
    expect(linkOf(g.links, "cite", "a", "b")).toBeDefined();
    expect(g.links.filter((l) => l.type === "cite")).toHaveLength(1);
  });

  it("同类型同对去重（A 引 B 与 B 引 A 只留一条）", () => {
    const g = buildWikiGraph([
      doc({ id: "a", sourceDocIds: ["b"] }),
      doc({ id: "b", sourceDocIds: ["a"] }),
    ]);
    expect(g.links.filter((l) => l.type === "cite")).toHaveLength(1);
  });
});

describe("标签共现边（tag）", () => {
  it("人工标签与 AI 建议标签合并后判交集，大小写归一", () => {
    const g = buildWikiGraph([
      doc({ id: "a", tags: ["Rust"] }),
      doc({ id: "b", aiTags: ["rust"] }),
      doc({ id: "c", tags: ["python"] }),
    ]);
    expect(linkOf(g.links, "tag", "a", "b")).toBeDefined();
    expect(linkOf(g.links, "tag", "a", "c")).toBeUndefined();
  });

  it("无标签的文档之间不产生标签边", () => {
    const g = buildWikiGraph([doc({ id: "a" }), doc({ id: "b" })]);
    expect(g.links).toHaveLength(0);
  });
});

describe("语义相似边（similar）", () => {
  /** 二维向量：手算余弦可预期（[2,1]·[1,2]=4，模长 √5·√5=5 → 0.8）。 */
  const V = {
    a: "[2,1]",
    b: "[1,2]",
    north: "[0,1]",
    empty: "[]",
    bad: "not-json",
  };

  it("余弦 ≥ 阈值才画线；正交向量不画", () => {
    const g = buildWikiGraph([
      doc({ id: "a", docEmbedding: V.a }),
      doc({ id: "b", docEmbedding: V.b }),
      doc({ id: "north", docEmbedding: V.north }),
    ]);
    expect(linkOf(g.links, "similar", "a", "b")).toBeDefined();
    expect(linkOf(g.links, "similar", "a", "north")).toBeUndefined();
  });

  it("坏向量（空数组 / 非 JSON）不参与也不报错", () => {
    const g = buildWikiGraph([
      doc({ id: "a", docEmbedding: V.a }),
      doc({ id: "empty", docEmbedding: V.empty }),
      doc({ id: "bad", docEmbedding: V.bad }),
    ]);
    expect(g.links.filter((l) => l.type === "similar")).toHaveLength(0);
  });

  it("阈值常量在 [0.7, 0.85] 的保守区间（防止有人调到 0.1 把图连成毛球）", () => {
    expect(GRAPH_SIMILAR_THRESHOLD).toBeGreaterThanOrEqual(0.7);
    expect(GRAPH_SIMILAR_THRESHOLD).toBeLessThanOrEqual(0.85);
  });
});

describe("节点形态与整体形状", () => {
  it("inbox 草稿 / synthesis / index / 普通 doc 各归其位", () => {
    const g = buildWikiGraph([
      doc({ id: "d1", inbox: true }),
      doc({ id: "d2", docKind: "synthesis" }),
      doc({ id: "d3", docKind: "index" }),
      doc({ id: "d4", docKind: "note" }),
    ]);
    const kinds = Object.fromEntries(g.nodes.map((n) => [n.id, n.kind]));
    expect(kinds.d1).toBe("draft");
    expect(kinds.d2).toBe("synthesis");
    expect(kinds.d3).toBe("index");
    expect(kinds.d4).toBe("doc");
  });

  it("空库返回空图（组件据此切空态）", () => {
    expect(buildWikiGraph([])).toEqual({ nodes: [], links: [] });
  });

  it("同一对文档可以同时有多种类型的边（类型不同不算重复）", () => {
    const g = buildWikiGraph([
      doc({ id: "a", tags: ["x"], sourceDocIds: ["b"] }),
      doc({ id: "b", tags: ["x"] }),
    ]);
    expect(g.links.filter((l) => l.source === "a" || l.target === "a")).toHaveLength(2);
  });
});


describe("双链边（link，P3）", () => {
  it("explicitLinks 两端在图内才画线；方向保留（A→B ≠ B→A，两条都画）", () => {
    const g = buildWikiGraph([doc({ id: "a" }), doc({ id: "b" })], {
      explicitLinks: [
        { sourceId: "a", targetId: "b" },
        { sourceId: "b", targetId: "a" },
        { sourceId: "a", targetId: "gone" }, // 孤儿：静默丢
        { sourceId: "a", targetId: "a" }, // 自链：不算
      ],
    });
    const linkEdges = g.links.filter((l) => l.type === "link");
    expect(linkEdges).toHaveLength(2);
    expect(linkEdges.some((l) => l.source === "a" && l.target === "b")).toBe(true);
    expect(linkEdges.some((l) => l.source === "b" && l.target === "a")).toBe(true);
  });

  it("同方向同对去重（不同 anchor 的同一目标表里已唯一，此处锁兜底）", () => {
    const g = buildWikiGraph([doc({ id: "a" }), doc({ id: "b" })], {
      explicitLinks: [
        { sourceId: "a", targetId: "b" },
        { sourceId: "a", targetId: "b" },
      ],
    });
    expect(g.links.filter((l) => l.type === "link")).toHaveLength(1);
  });

  it("不传 explicitLinks 就没有 link 边（旧调用方零破坏）", () => {
    const g = buildWikiGraph([doc({ id: "a" }), doc({ id: "b" })]);
    expect(g.links.filter((l) => l.type === "link")).toHaveLength(0);
  });
});
