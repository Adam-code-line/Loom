/**
 * 阅读知识树派生回归。
 *
 *   npx vitest run verify/reader-tree.test.ts
 *
 * 锁的是阅读左栏层级口径：空间 → 主题 → 归属文档、多主题主归属、
 * 当前路径、上一篇/下一篇、孤儿来源过滤与未归档语义。
 */
import { describe, expect, it } from "vitest";

import {
  buildReaderTree,
  pickPrimaryTopic,
  type ReaderTreeDocInput,
} from "../src/lib/documents/reader-tree";
import type { TopicCard, TopicCategory } from "../src/lib/wiki/topics";

function topic(partial: Partial<TopicCard> & { id: string }): TopicCard {
  return {
    title: `主题${partial.id}`,
    lead: "",
    status: "ok",
    sourceDocIds: [],
    sourceCount: 0,
    pendingMergeDocs: [],
    pendingMergeCount: 0,
    categoryKey: "folder:p",
    categoryName: "产品",
    pinned: false,
    relatedTopicIds: [],
    updatedAt: 0,
    tags: [],
    ...partial,
  };
}

function category(key: string, name: string, topicIds: string[]): TopicCategory {
  return { key, name, topicIds, docCount: topicIds.length };
}

function doc(
  id: string,
  title: string,
  options?: { tags?: string[]; updatedAt?: number },
): ReaderTreeDocInput {
  return {
    id,
    title,
    tags: options?.tags ?? [],
    aiTags: [],
    updatedAt: options?.updatedAt ?? 0,
  };
}

describe("buildReaderTree", () => {
  it("按空间 → 主题 → 文档建树，并定位当前文档路径", () => {
    const topics = [
      topic({ id: "t1", title: "CORS", sourceDocIds: ["d1", "d2"], sourceCount: 2 }),
      topic({
        id: "t2",
        title: "缓存",
        categoryKey: "folder:t",
        categoryName: "技术",
        sourceDocIds: ["d3"],
        sourceCount: 1,
      }),
    ];
    const categories = [
      category("folder:p", "产品", ["t1"]),
      category("folder:t", "技术", ["t2"]),
    ];
    const docs = [doc("d1", "文档一", { updatedAt: 3 }), doc("d2", "文档二", { updatedAt: 2 }), doc("d3", "文档三")];

    const tree = buildReaderTree({ topics, categories, docs, currentDocId: "d1" });

    expect(tree.spaces.map((space) => space.title)).toEqual(["产品", "技术"]);
    expect(tree.spaces[0].children[0].children.map((node) => node.id)).toEqual(["d1", "d2"]);
    expect(tree.currentPath).toEqual(["folder:p", "t1", "d1"]);
    expect(tree.currentTopicId).toBe("t1");
    expect(tree.currentSpaceName).toBe("产品");
    expect(tree.prev).toBeUndefined();
    expect(tree.next?.id).toBe("d2");
    expect(tree.unfiled).toBe(false);
  });

  it("多主题引用时只放进主归属，其他主题记录为也属于", () => {
    const topics = [
      topic({ id: "t1", title: "CORS", tags: ["cors", "安全"], sourceDocIds: ["d1"], sourceCount: 1 }),
      topic({ id: "t2", title: "安全", tags: ["安全"], sourceDocIds: ["d1"], sourceCount: 1 }),
    ];
    const categories = [category("folder:p", "产品", ["t1", "t2"])];
    const docs = [doc("d1", "跨域笔记", { tags: ["cors"], updatedAt: 1 })];

    const tree = buildReaderTree({ topics, categories, docs, currentDocId: "d1" });
    const cors = tree.spaces[0].children.find((node) => node.id === "t1")!;
    const security = tree.spaces[0].children.find((node) => node.id === "t2")!;

    expect(cors.children.map((node) => node.id)).toEqual(["d1"]);
    expect(cors.children[0].alsoIn.map((item) => item.id)).toEqual(["t2"]);
    expect(security.children).toEqual([]);
    expect(security.elsewhereCount).toBe(1);
    expect(tree.currentTopicId).toBe("t1");
    expect(tree.alsoIn.map((item) => item.id)).toEqual(["t2"]);
  });

  it("没有标签线索时按置顶、更新时间选主归属", () => {
    const a = topic({ id: "a", sourceDocIds: ["d1"], updatedAt: 10 });
    const b = topic({ id: "b", sourceDocIds: ["d1"], updatedAt: 5, pinned: true });
    expect(pickPrimaryTopic([a, b], doc("d1", "文档"))?.id).toBe("b");
  });

  it("主题页定位到分类路径，并给出同分类相邻主题", () => {
    const topics = [
      topic({ id: "t1", title: "A", updatedAt: 3 }),
      topic({ id: "t2", title: "B", updatedAt: 2 }),
      topic({ id: "t3", title: "C", updatedAt: 1 }),
    ];
    const categories = [category("folder:p", "产品", ["t1", "t2", "t3"])];

    const tree = buildReaderTree({
      topics,
      categories,
      docs: [],
      currentDocId: "t2",
      currentDocKind: "synthesis",
    });

    expect(tree.currentPath).toEqual(["folder:p", "t2"]);
    expect(tree.currentTopicTitle).toBe("B");
    expect(tree.prev?.id).toBe("t1");
    expect(tree.next?.id).toBe("t3");
    expect(tree.unfiled).toBe(false);
  });

  it("普通文档未归入主题时标记未归档，但树仍然完整", () => {
    const topics = [topic({ id: "t1", sourceDocIds: ["d1"], sourceCount: 1 })];
    const categories = [category("folder:p", "产品", ["t1"])];
    const docs = [doc("d1", "文档一"), doc("free", "散落文档")];

    const tree = buildReaderTree({ topics, categories, docs, currentDocId: "free" });

    expect(tree.unfiled).toBe(true);
    expect(tree.currentPath).toEqual([]);
    expect(tree.spaces).toHaveLength(1);
    expect(tree.spaces[0].children[0].children.map((node) => node.id)).toEqual(["d1"]);
  });

  it("索引页不标记未归档；孤儿来源被剔除", () => {
    const topics = [
      topic({ id: "t1", sourceDocIds: ["d1", "missing"], sourceCount: 2 }),
    ];
    const categories = [category("folder:p", "产品", ["t1"])];
    const docs = [doc("d1", "文档一")];

    const tree = buildReaderTree({
      topics,
      categories,
      docs,
      currentDocId: "index-1",
      currentDocKind: "index",
    });

    expect(tree.unfiled).toBe(false);
    expect(tree.spaces[0].children[0].sourceCount).toBe(1);
    expect(tree.spaces[0].children[0].children.map((node) => node.id)).toEqual(["d1"]);
  });

  it("分类门户链接对标签分类做 URL 编码", () => {
    const topics = [topic({ id: "t1", categoryKey: "tag:CORS", categoryName: "CORS" })];
    const categories = [category("tag:CORS", "CORS", ["t1"])];

    const tree = buildReaderTree({ topics, categories, docs: [], currentDocId: "t1" });
    expect(tree.spaces[0].href).toBe("/docs/wiki/c/tag%3ACORS");
  });
});
