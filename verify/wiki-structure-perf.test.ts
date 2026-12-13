/**
 * 长树性能护栏（索引树可视化维护与自动归位方案 §十：500 节点流畅）。
 *
 * 数据层必须保持线性：一次建树 + 视图投影 + 结构体检在 1600 个节点下
 * 仍应远低于一帧的交互预算。这里只卡"没有退化到 O(n²)"的宽松上限，
 * 不做微基准（CI 机器差异大，紧阈值会变成噪音）。
 */
import { describe, expect, it } from "vitest";

import { INDEX_DOC_KIND, TOPIC_DOC_KIND } from "../src/lib/documents/taxonomy";
import { buildWikiIndexTree } from "../src/lib/wiki/index-tree";
import { buildStructureHealth, buildWikiStructureView } from "../src/lib/wiki/index-structure";

function buildLargeTree() {
  const rows: Array<{ documentId: string; parentId: string | null; position: number }> = [];
  const documents: Array<{
    id: string;
    title: string;
    docKind: string;
    inbox: boolean;
    pinned: boolean;
    updatedAt: number;
    sourceDocIds: string[];
  }> = [];
  const ROOTS = 20;
  const CHILDREN = 5;
  const TOPICS = 15;
  for (let r = 0; r < ROOTS; r += 1) {
    rows.push({ documentId: `index-r${r}`, parentId: null, position: r });
    documents.push({
      id: `index-r${r}`,
      title: `根 ${r}`,
      docKind: INDEX_DOC_KIND,
      inbox: false,
      pinned: false,
      updatedAt: 0,
      sourceDocIds: [],
    });
    for (let c = 0; c < CHILDREN; c += 1) {
      const indexId = `index-r${r}-c${c}`;
      rows.push({ documentId: indexId, parentId: `index-r${r}`, position: c });
      documents.push({
        id: indexId,
        title: `子 ${r}-${c}`,
        docKind: INDEX_DOC_KIND,
        inbox: false,
        pinned: false,
        updatedAt: 0,
        sourceDocIds: [],
      });
      for (let t = 0; t < TOPICS; t += 1) {
        const topicId = `topic-${r}-${c}-${t}`;
        rows.push({ documentId: topicId, parentId: indexId, position: t });
        documents.push({
          id: topicId,
          title: `主题 ${r}-${c}-${t}`,
          docKind: TOPIC_DOC_KIND,
          inbox: false,
          pinned: false,
          updatedAt: 0,
          sourceDocIds: [`src-${r}-${c}-${t}`],
        });
      }
    }
  }
  const tree = buildWikiIndexTree({
    rows,
    documents,
    sourceDocs: [],
  });
  return { tree, nodeCount: rows.length };
}

describe("长树数据层性能", () => {
  it("1600 个节点的建树 + 视图 + 体检保持线性", () => {
    const { tree, nodeCount } = buildLargeTree();
    expect(nodeCount).toBe(20 + 100 + 1500);

    const startedAt = performance.now();
    const view = buildWikiStructureView(tree);
    const issues = buildStructureHealth(view);
    const elapsed = performance.now() - startedAt;

    expect(view.stats.indexCount).toBe(120);
    expect(view.stats.topicCount).toBe(1500);
    expect(view.stats.unplacedTopicCount).toBe(0);
    expect(view.roots).toHaveLength(20);
    expect(view.indexOptions).toHaveLength(120);
    // 节点都有主题归属：只剩「根索引过多」这一条提示。
    expect(issues.map((issue) => issue.kind)).toEqual(["root_spread"]);
    expect(elapsed).toBeLessThan(150);
  });
});
