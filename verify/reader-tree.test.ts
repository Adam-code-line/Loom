/**
 * 阅读左栏统一索引树投影回归
 * （docs/04-知识区与Wiki/Wiki统一索引树方案.md §八）。
 *
 *   npx vitest run verify/reader-tree.test.ts
 *
 * 锁的是：索引可嵌套、路径与树完全同源、主展开位置来自显式树先序、
 * 上一篇 / 下一篇按同层显式顺序、普通文档未归入主题才标记未归档。
 */
import { describe, expect, it } from "vitest";

import {
  buildWikiIndexTree,
  type BuildWikiIndexTreeInput,
  type WikiNavigationTree,
  type WikiNodeDocument,
} from "../src/lib/wiki/index-tree";
import {
  buildReaderTree,
  type ReaderTreeCurrentDoc,
} from "../src/lib/documents/reader-tree";

const indexDoc = (
  id: string,
  title = id,
  overrides: Partial<WikiNodeDocument> = {},
): WikiNodeDocument => ({
  id,
  title,
  docKind: "index",
  inbox: false,
  pinned: false,
  updatedAt: 0,
  sourceDocIds: [],
  ...overrides,
});

const topicDoc = (
  id: string,
  sourceDocIds: string[] = [],
  overrides: Partial<WikiNodeDocument> = {},
): WikiNodeDocument => ({
  id,
  title: id,
  docKind: "synthesis",
  inbox: false,
  pinned: false,
  updatedAt: 0,
  sourceDocIds,
  ...overrides,
});

const sourceDoc = (id: string, updatedAt = 0) => ({ id, title: id, updatedAt });

const row = (documentId: string, parentId: string | null, position = 0) => ({
  documentId,
  parentId,
  position,
});

const current = (
  id: string,
  docKind = "note",
  inbox = false,
): ReaderTreeCurrentDoc => ({ id, docKind, inbox });

function navigation(overrides: Partial<BuildWikiIndexTreeInput>): WikiNavigationTree {
  return buildWikiIndexTree({ rows: [], documents: [], ...overrides });
}

describe("嵌套索引与当前路径", () => {
  const makeNav = (currentDocId: string) =>
    navigation({
      rows: [
        row("tech", null, 0),
        row("web", "tech", 0),
        row("frontend", "web", 0),
        row("database", "tech", 1),
      ],
      documents: [
        indexDoc("tech", "技术"),
        indexDoc("web", "前端"),
        topicDoc("frontend", ["d1", "d2"]),
        topicDoc("database", ["d3"]),
      ],
      sourceDocs: [sourceDoc("d1", 3), sourceDoc("d2", 2), sourceDoc("d3", 1)],
      currentDocId,
    });
  const nav = makeNav("d1");

  it("索引 → 子索引 → 主题 → 来源文档，路径与树同源", () => {
    const tree = buildReaderTree(nav, current("d1"));

    expect(tree.roots.map((node) => node.id)).toEqual(["tech"]);
    const tech = tree.roots[0];
    expect(tech.children.map((node) => node.id)).toEqual(["web", "database"]);
    const web = tech.children[0];
    expect(web.kind).toBe("index");
    if (web.kind !== "index") throw new Error("expected index");
    expect(web.children.map((node) => node.id)).toEqual(["frontend"]);
    const frontend = web.children[0];
    if (frontend.kind !== "topic") throw new Error("expected topic");
    expect(frontend.children.map((node) => node.id)).toEqual(["d1", "d2"]);

    expect(tree.currentPath).toEqual(["tech", "web", "frontend", "d1"]);
    expect(tree.currentIndexTrail).toEqual([
      { id: "tech", title: "技术" },
      { id: "web", title: "前端" },
    ]);
    expect(tree.currentTopicId).toBe("frontend");
    expect(tree.unfiled).toBe(false);
    expect(tree.prev).toBeUndefined();
    expect(tree.next?.id).toBe("d2");
    expect(tree.topicCount).toBe(2);
  });

  it("主题页路径到主题为止，并在同层主题之间给出相邻项", () => {
    const withSibling = navigation({
      rows: [
        row("tech", null, 0),
        row("web", "tech", 0),
        row("frontend", "web", 0),
        row("cache", "web", 1),
      ],
      documents: [
        indexDoc("tech", "技术"),
        indexDoc("web", "前端"),
        topicDoc("frontend", ["d1"]),
        topicDoc("cache", ["d2"]),
      ],
      sourceDocs: [sourceDoc("d1"), sourceDoc("d2")],
      currentDocId: "frontend",
    });
    const tree = buildReaderTree(withSibling, current("frontend", "synthesis"));

    expect(tree.currentPath).toEqual(["tech", "web", "frontend"]);
    expect(tree.currentIndexTrail.map((item) => item.id)).toEqual(["tech", "web"]);
    expect(tree.currentTopicTitle).toBe("frontend");
    expect(tree.prev).toBeUndefined();
    expect(tree.next?.id).toBe("cache");
    expect(tree.next?.kind).toBe("topic");
    expect(tree.unfiled).toBe(false);
  });

  it("索引页高亮自身，路径不含自身，相邻项按同层显式顺序", () => {
    const tree = buildReaderTree(makeNav("web"), current("web", "index"));

    expect(tree.currentPath).toEqual(["tech", "web"]);
    expect(tree.currentIndexTrail.map((item) => item.id)).toEqual(["tech"]);
    expect(tree.currentTopicId).toBeUndefined();
    expect(tree.next?.id).toBe("database");
    expect(tree.next?.kind).toBe("topic");
    expect(tree.unfiled).toBe(false);
  });

  it("根索引没有索引面包屑，相邻项按根顺序", () => {
    const withTwoRoots = navigation({
      rows: [row("tech", null, 0), row("life", null, 1)],
      documents: [indexDoc("tech", "技术"), indexDoc("life", "生活")],
      currentDocId: "life",
    });
    const tree = buildReaderTree(withTwoRoots, current("life", "index"));

    expect(tree.currentIndexTrail).toEqual([]);
    expect(tree.currentPath).toEqual(["life"]);
    expect(tree.prev?.id).toBe("tech");
    expect(tree.prev?.kind).toBe("index");
    expect(tree.next).toBeUndefined();
  });

  it("索引页投影带直接子节点（正文外目录），主题页 / 普通文档没有", () => {
    const indexTree = buildReaderTree(makeNav("web"), current("web", "index"));
    expect(indexTree.currentIndex?.id).toBe("web");
    expect(indexTree.currentIndex?.children.map((node) => node.id)).toEqual(["frontend"]);

    const topicTree = buildReaderTree(makeNav("frontend"), current("frontend", "synthesis"));
    expect(topicTree.currentIndex).toBeUndefined();

    const docTree = buildReaderTree(makeNav("d1"), current("d1"));
    expect(docTree.currentIndex).toBeUndefined();
  });
});

describe("未归入索引与未归档", () => {
  it("未放置主题进入虚拟分组，而不是从树里消失", () => {
    const nav = navigation({
      rows: [],
      documents: [topicDoc("loose", ["d1"])],
      sourceDocs: [sourceDoc("d1")],
      currentDocId: "loose",
    });
    const tree = buildReaderTree(nav, current("loose", "synthesis"));

    expect(tree.roots).toEqual([]);
    expect(tree.unplacedTopics.map((node) => node.id)).toEqual(["loose"]);
    expect(tree.currentPath).toEqual(["loose"]);
    expect(tree.currentIndexTrail).toEqual([]);
    expect(tree.currentTopicId).toBe("loose");
    expect(tree.unfiled).toBe(false);
  });

  it("普通文档未归入任何主题时标记未归档，但树仍然完整", () => {
    const nav = navigation({
      rows: [row("tech", null, 0), row("t1", "tech", 0)],
      documents: [indexDoc("tech", "技术"), topicDoc("t1", ["d1"])],
      sourceDocs: [sourceDoc("d1")],
      currentDocId: "free",
    });
    const tree = buildReaderTree(nav, current("free"));

    expect(tree.unfiled).toBe(true);
    expect(tree.currentPath).toEqual([]);
    expect(tree.roots).toHaveLength(1);
    expect(tree.roots[0].children[0].kind).toBe("topic");
  });

  it("草稿主题不进入可见树，也不标记普通文档式未归档", () => {
    const nav = navigation({
      rows: [row("tech", null, 0), row("draft-topic", "tech", 0)],
      documents: [
        indexDoc("tech", "技术"),
        topicDoc("draft-topic", [], { inbox: true }),
      ],
      currentDocId: "draft-topic",
    });
    const tree = buildReaderTree(nav, current("draft-topic", "synthesis"));

    expect(tree.currentPath).toEqual([]);
    expect(tree.unfiled).toBe(false);
    expect(tree.roots[0].children).toEqual([]);
  });

  it("空树不造占位节点，普通文档回退为未归档", () => {
    const tree = buildReaderTree(navigation({}), current("note"));
    expect(tree.roots).toEqual([]);
    expect(tree.unplacedTopics).toEqual([]);
    expect(tree.currentPath).toEqual([]);
    expect(tree.unfiled).toBe(true);
  });
});

describe("多主题主展开位置", () => {
  it("已放置主题先序展开，其他主题进入也属于", () => {
    const nav = navigation({
      rows: [row("tech", null, 0), row("t1", "tech", 0)],
      documents: [
        indexDoc("tech", "技术"),
        topicDoc("t1", ["shared"]),
        topicDoc("t2", ["shared"]),
      ],
      sourceDocs: [sourceDoc("shared")],
      currentDocId: "shared",
    });
    const tree = buildReaderTree(nav, current("shared"));

    expect(tree.currentPath).toEqual(["tech", "t1", "shared"]);
    expect(tree.currentTopicId).toBe("t1");
    expect(tree.alsoIn).toEqual([{ id: "t2", title: "t2" }]);

    const tech = tree.roots[0];
    const t1 = tech.children[0];
    if (t1.kind !== "topic") throw new Error("expected topic");
    expect(t1.children[0].alsoIn).toEqual([{ id: "t2", title: "t2" }]);
  });
});
