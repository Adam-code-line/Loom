/**
 * Wiki 统一索引树回归（docs/04-知识区与Wiki/Wiki统一索引树方案.md §十二）。
 *
 *   npx vitest run verify/wiki-index-tree.test.ts
 *
 * 锁的是建树顺序、路径、多主题主展开位置、坏数据降级与移动校验；
 * 这些口径一旦漂移，Wiki 首页、阅读左栏和全局索引快照就会各走一套。
 */
import { describe, expect, it } from "vitest";

import {
  COMPILED_DOC_KINDS,
  INDEX_DOC_KIND,
  TOPIC_DOC_KIND,
  isIndexDoc,
} from "../src/lib/documents/taxonomy";
import {
  buildWikiIndexTree,
  INDEX_PAGE_TITLE,
  validateWikiNodeMove,
  type BuildWikiIndexTreeInput,
  type WikiIndexTreeNode,
  type WikiNavigationRow,
  type WikiNodeDocument,
  type WikiTopicTreeNode,
} from "../src/lib/wiki/index-tree";
import { buildIndexPathsByDocId, buildWikiIndexNav } from "../src/lib/wiki/index-nav";

const indexDoc = (
  id: string,
  overrides: Partial<WikiNodeDocument> = {},
): WikiNodeDocument => ({
  id,
  title: id,
  docKind: INDEX_DOC_KIND,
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
  docKind: TOPIC_DOC_KIND,
  inbox: false,
  pinned: false,
  updatedAt: 0,
  sourceDocIds,
  ...overrides,
});

const sourceDoc = (id: string, updatedAt = 0) => ({ id, title: id, updatedAt });

const row = (
  documentId: string,
  parentId: string | null,
  position = 0,
): WikiNavigationRow => ({ documentId, parentId, position });

function build(overrides: Partial<BuildWikiIndexTreeInput>) {
  return buildWikiIndexTree({ rows: [], documents: [], ...overrides });
}

const asIndex = (node: unknown): WikiIndexTreeNode => node as WikiIndexTreeNode;
const asTopic = (node: unknown): WikiTopicTreeNode => node as WikiTopicTreeNode;

describe("建树与排序", () => {
  it("根索引 → 子索引 / 主题 → 来源文档，保持显式顺序", () => {
    const tree = build({
      rows: [
        row("tech", null, 0),
        row("db", null, 1),
        row("web", "tech", 0),
        row("frontend", "web", 0),
        row("database", "db", 0),
      ],
      documents: [
        indexDoc("tech"),
        indexDoc("db"),
        indexDoc("web"),
        topicDoc("frontend", ["cors", "cache"]),
        topicDoc("database", ["pg"]),
      ],
      sourceDocs: [sourceDoc("cors"), sourceDoc("cache"), sourceDoc("pg")],
    });

    expect(tree.roots.map((node) => node.id)).toEqual(["tech", "db"]);
    const tech = asIndex(tree.roots[0]);
    const web = asIndex(tech.children[0]);
    expect(web.id).toBe("web");
    expect(web.children.map((node) => node.id)).toEqual(["frontend"]);
    expect(asTopic(web.children[0]).children.map((node) => node.id)).toEqual([
      "cors",
      "cache",
    ]);
    expect(tree.stats).toMatchObject({
      indexCount: 3,
      topicCount: 2,
      unplacedTopicCount: 0,
      sourceRecords: 3,
      coveredDocs: 3,
    });
  });

  it("未登记的正式索引作根，未登记主题进未归入索引", () => {
    const tree = build({
      rows: [],
      documents: [indexDoc("tech"), topicDoc("loose", ["a"])],
      sourceDocs: [sourceDoc("a")],
    });
    expect(tree.roots.map((node) => node.id)).toEqual(["tech"]);
    expect(tree.unplacedTopics.map((node) => node.id)).toEqual(["loose"]);
    expect(tree.stats.unplacedTopicCount).toBe(1);
  });

  it("同级排序：position → 标题 → id", () => {
    const tree = build({
      rows: [
        row("later", null, 2),
        row("first", null, 0),
        row("same-b", null, 1),
        row("same-a", null, 1),
      ],
      documents: [
        indexDoc("later"),
        indexDoc("first"),
        indexDoc("same-b", { title: "乙" }),
        indexDoc("same-a", { title: "甲" }),
      ],
    });
    expect(tree.roots.map((node) => node.id)).toEqual([
      "first",
      "same-a",
      "same-b",
      "later",
    ]);
  });

  it("空库返回空树且统计为零", () => {
    const tree = build({});
    expect(tree.roots).toEqual([]);
    expect(tree.unplacedTopics).toEqual([]);
    expect(tree.currentPath).toEqual([]);
    expect(tree.invalidNodes).toEqual([]);
    expect(tree.stats).toEqual({
      indexCount: 0,
      topicCount: 0,
      unplacedTopicCount: 0,
      sourceRecords: 0,
      coveredDocs: 0,
    });
  });
});

describe("路径与当前节点", () => {
  const tree = build({
    rows: [
      row("tech", null, 0),
      row("web", "tech", 0),
      row("frontend", "web", 0),
      row("loose", null, 0),
    ],
    documents: [
      indexDoc("tech"),
      indexDoc("web"),
      topicDoc("frontend", ["cors"]),
      topicDoc("loose", ["misc"]),
    ],
    sourceDocs: [sourceDoc("cors"), sourceDoc("misc")],
    currentDocId: "cors",
  });

  it("索引 / 主题 / 来源叶子共享同一条路径", () => {
    expect(tree.pathByDocId.get("tech")).toEqual(["tech"]);
    expect(tree.pathByDocId.get("frontend")).toEqual(["tech", "web", "frontend"]);
    expect(tree.pathByDocId.get("cors")).toEqual(["tech", "web", "frontend", "cors"]);
    expect(tree.currentPath).toEqual(["tech", "web", "frontend", "cors"]);
  });

  it("未归入索引主题的路径以自身为根", () => {
    expect(tree.pathByDocId.get("loose")).toEqual(["loose"]);
    expect(tree.pathByDocId.get("misc")).toEqual(["loose", "misc"]);
  });
});

describe("多主题引用与来源展开", () => {
  it("已放置主题先序优先，其余主题进 alsoIn", () => {
    const tree = build({
      rows: [row("tech", null, 0), row("z-frontend", "tech", 0)],
      documents: [
        indexDoc("tech"),
        topicDoc("z-frontend", ["shared"]),
        topicDoc("a-misc", ["shared", "own"]),
      ],
      sourceDocs: [sourceDoc("shared"), sourceDoc("own")],
    });

    const frontend = asTopic(asIndex(tree.roots[0]).children[0]);
    expect(frontend.children.map((node) => node.id)).toEqual(["shared"]);
    expect(frontend.children[0].alsoIn).toEqual([{ id: "a-misc", title: "a-misc" }]);

    const misc = asTopic(tree.unplacedTopics[0]);
    expect(misc.children.map((node) => node.id)).toEqual(["own"]);
    expect(misc.elsewhereCount).toBe(1);
    expect(tree.stats.sourceRecords).toBe(3);
    expect(tree.stats.coveredDocs).toBe(2);
  });

  it("只有未放置主题引用时按 id 稳定选择主展开位置", () => {
    const tree = build({
      rows: [row("t-b", null, 0), row("t-a", null, 1)],
      documents: [topicDoc("t-b", ["doc"]), topicDoc("t-a", ["doc"])],
      sourceDocs: [sourceDoc("doc")],
    });

    const [first, second] = tree.unplacedTopics;
    expect(first.id).toBe("t-b");
    expect(first.children).toEqual([]);
    expect(second.id).toBe("t-a");
    expect(second.children.map((node) => node.id)).toEqual(["doc"]);
    expect(second.children[0].alsoIn).toEqual([{ id: "t-b", title: "t-b" }]);
  });

  it("来源去自引、去重、剔除不存在文档，并保持声明顺序", () => {
    const tree = build({
      rows: [row("topic", null, 0)],
      documents: [topicDoc("topic", ["topic", "b", "b", "gone", "a"])],
      sourceDocs: [sourceDoc("a"), sourceDoc("b")],
    });
    const topic = asTopic(tree.unplacedTopics[0]);
    expect(topic.sourceDocIds).toEqual(["b", "a"]);
    expect(topic.children.map((node) => node.id)).toEqual(["b", "a"]);
    expect(topic.sourceCount).toBe(2);
    expect(topic.elsewhereCount).toBe(0);
  });
});

describe("递归统计", () => {
  it("索引递归统计去重后代主题与来源", () => {
    const tree = build({
      rows: [
        row("tech", null, 0),
        row("web", "tech", 0),
        row("frontend", "web", 0),
        row("database", "tech", 1),
      ],
      documents: [
        indexDoc("tech"),
        indexDoc("web"),
        topicDoc("frontend", ["a", "b"]),
        topicDoc("database", ["c"]),
      ],
      sourceDocs: [sourceDoc("a"), sourceDoc("b"), sourceDoc("c")],
    });

    const tech = asIndex(tree.roots[0]);
    expect(tech.directTopicCount).toBe(1);
    expect(tech.recursiveTopicCount).toBe(2);
    expect(tech.recursiveDocCount).toBe(3);

    const web = asIndex(tech.children[0]);
    expect(web.directTopicCount).toBe(1);
    expect(web.recursiveTopicCount).toBe(1);
    expect(web.recursiveDocCount).toBe(2);
  });
});

describe("坏数据降级", () => {
  it("环整组排除，子节点上移为根，其他树不受影响", () => {
    const tree = build({
      rows: [
        row("a", "b", 0),
        row("b", "a", 0),
        row("d", "a", 0),
        row("c", null, 0),
      ],
      documents: [indexDoc("a"), indexDoc("b"), indexDoc("d"), indexDoc("c")],
    });

    expect(tree.roots.map((node) => node.id).sort()).toEqual(["c", "d"]);
    expect(
      tree.invalidNodes
        .filter((node) => node.reason === "cycle")
        .map((node) => node.documentId)
        .sort(),
    ).toEqual(["a", "b"]);
  });

  it("孤儿父节点降级为根并留痕", () => {
    const tree = build({
      rows: [row("tech", "missing-parent", 0)],
      documents: [indexDoc("tech")],
    });
    expect(tree.roots.map((node) => node.id)).toEqual(["tech"]);
    expect(tree.invalidNodes).toEqual([
      { documentId: "tech", reason: "orphan-parent", parentId: "missing-parent" },
    ]);
  });

  it("草稿索引不进入可见树，但子主题上移而不是消失", () => {
    const tree = build({
      rows: [
        row("tech", null, 0),
        row("draft-index", "tech", 0),
        row("topic", "draft-index", 0),
      ],
      documents: [
        indexDoc("tech"),
        indexDoc("draft-index", { inbox: true }),
        topicDoc("topic", []),
      ],
    });
    expect(tree.roots.map((node) => node.id)).toEqual(["tech"]);
    expect(asIndex(tree.roots[0]).children.map((node) => node.id)).toEqual(["topic"]);
    expect(tree.invalidNodes).toEqual([
      { documentId: "draft-index", reason: "draft", parentId: "tech" },
    ]);
  });

  it("普通文档被登记为节点时排除并留痕", () => {
    const tree = build({
      rows: [row("note", null, 0)],
      documents: [
        {
          id: "note",
          title: "note",
          docKind: "note",
          inbox: false,
          updatedAt: 0,
        },
      ],
    });
    expect(tree.roots).toEqual([]);
    expect(tree.invalidNodes).toEqual([
      { documentId: "note", reason: "not-node-kind", parentId: null },
    ]);
  });

  it("主题当父节点时子索引降级为根并留痕", () => {
    const tree = build({
      rows: [
        row("tech", null, 0),
        row("topic", "tech", 0),
        row("child-index", "topic", 0),
      ],
      documents: [indexDoc("tech"), topicDoc("topic"), indexDoc("child-index")],
    });
    expect(tree.roots.map((node) => node.id).sort()).toEqual(["child-index", "tech"]);
    expect(tree.invalidNodes).toEqual([
      { documentId: "child-index", reason: "topic-parent", parentId: "topic" },
    ]);
  });
});

describe("全局快照不参与导航树", () => {
  it("快照文档没有关系行时不会被当成 0 主题的根索引", () => {
    const tree = build({
      documents: [
        indexDoc("snap", { title: INDEX_PAGE_TITLE }),
        indexDoc("tech", { title: "技术" }),
        topicDoc("topic", ["a"]),
      ],
      sourceDocs: [sourceDoc("a")],
    });
    expect(tree.roots.map((node) => node.id)).toEqual(["tech"]);
    expect(tree.unplacedTopics.map((node) => node.id)).toEqual(["topic"]);
    expect(tree.stats.indexCount).toBe(1);
  });

  it("残留关系行被忽略，且不进入坏数据清单", () => {
    const tree = build({
      rows: [row("snap", null, 0), row("tech", null, 1)],
      documents: [
        indexDoc("snap", { title: INDEX_PAGE_TITLE }),
        indexDoc("tech"),
      ],
    });
    expect(tree.roots.map((node) => node.id)).toEqual(["tech"]);
    expect(tree.invalidNodes).toEqual([]);
  });

  it("快照不能作为可移动节点或父索引", () => {
    const documents = [
      indexDoc("snap", { title: INDEX_PAGE_TITLE }),
      indexDoc("tech"),
      topicDoc("frontend"),
    ];
    expect(
      validateWikiNodeMove({
        rows: [],
        documents,
        documentId: "snap",
        parentId: null,
      }),
    ).toEqual({ ok: false, reason: "not-node-kind" });
    expect(
      validateWikiNodeMove({
        rows: [],
        documents,
        documentId: "frontend",
        parentId: "snap",
      }),
    ).toEqual({ ok: false, reason: "parent-not-index" });
  });
});

describe("移动校验", () => {
  const rows = [
    row("tech", null, 0),
    row("web", "tech", 0),
    row("frontend", "web", 0),
    row("other", null, 1),
  ];
  const documents: WikiNodeDocument[] = [
    indexDoc("tech"),
    indexDoc("web"),
    indexDoc("other"),
    topicDoc("frontend"),
    indexDoc("draft-index", { inbox: true }),
    { id: "note", title: "note", docKind: "note", inbox: false, updatedAt: 0 },
  ];

  const validate = (documentId: string, parentId: string | null, docs = documents) =>
    validateWikiNodeMove({ rows, documents: docs, documentId, parentId });

  it("允许移动到另一个索引或根 / 未归入索引", () => {
    expect(validate("frontend", "other")).toEqual({ ok: true });
    expect(validate("frontend", null)).toEqual({ ok: true });
    expect(validate("web", null)).toEqual({ ok: true });
  });

  it("拒绝自挂与挂到自己的后代", () => {
    expect(validate("tech", "tech")).toEqual({ ok: false, reason: "self-parent" });
    expect(validate("tech", "web")).toEqual({ ok: false, reason: "cycle" });
  });

  it("拒绝主题 / 草稿 / 普通文档 / 缺失文档作为父节点", () => {
    expect(validate("other", "frontend")).toEqual({
      ok: false,
      reason: "parent-not-index",
    });
    expect(validate("other", "draft-index")).toEqual({
      ok: false,
      reason: "parent-draft",
    });
    expect(validate("other", "note")).toEqual({
      ok: false,
      reason: "parent-not-index",
    });
    expect(validate("other", "missing")).toEqual({
      ok: false,
      reason: "parent-missing",
    });
  });

  it("拒绝草稿 / 普通 / 缺失的源节点", () => {
    expect(validate("draft-index", null)).toEqual({ ok: false, reason: "draft" });
    expect(validate("note", null)).toEqual({ ok: false, reason: "not-node-kind" });
    expect(validate("missing", null)).toEqual({
      ok: false,
      reason: "document-missing",
    });
  });

  it("拒绝跨 owner 的父节点", () => {
    const docs = [
      indexDoc("child", { ownerId: "u1" }),
      indexDoc("parent", { ownerId: "u2" }),
    ];
    expect(
      validateWikiNodeMove({
        rows: [],
        documents: docs,
        documentId: "child",
        parentId: "parent",
      }),
    ).toEqual({ ok: false, reason: "cross-owner" });
  });
});

describe("taxonomy 口径", () => {
  it("索引 / 主题常量同时供给 SQL 与内存谓词", () => {
    expect(INDEX_DOC_KIND).toBe("index");
    expect(COMPILED_DOC_KINDS).toContain(INDEX_DOC_KIND);
    expect(COMPILED_DOC_KINDS).toContain(TOPIC_DOC_KIND);
    expect(isIndexDoc({ docKind: INDEX_DOC_KIND })).toBe(true);
    expect(isIndexDoc({ docKind: TOPIC_DOC_KIND })).toBe(false);
  });
});

describe("首页知识目录投影", () => {
  it("索引 → 子索引 / 主题的层级与顺序不变，来源叶子不进入目录", () => {
    const tree = build({
      rows: [
        row("tech", null, 0),
        row("web", "tech", 0),
        row("frontend", "web", 0),
        row("loose", null, 1),
      ],
      documents: [
        indexDoc("tech", { title: "技术" }),
        indexDoc("web", { title: "前端" }),
        topicDoc("frontend", ["cors"], { title: "前端笔记" }),
        topicDoc("loose", [], { title: "散落主题" }),
      ],
      sourceDocs: [sourceDoc("cors")],
    });

    const nav = buildWikiIndexNav(tree);
    expect(nav.roots.map((node) => node.title)).toEqual(["技术"]);
    const tech = nav.roots[0];
    expect(tech.topicCount).toBe(1);
    expect(tech.children[0]).toMatchObject({ kind: "index", title: "前端" });
    const web = tech.children[0];
    expect(web.kind === "index" ? web.children : []).toEqual([
      { kind: "topic", id: "frontend", title: "前端笔记", sourceCount: 1 },
    ]);
    expect(nav.unplacedTopics).toEqual([
      { kind: "topic", id: "loose", title: "散落主题", sourceCount: 0 },
    ]);
    expect(nav).toMatchObject({ indexCount: 2, topicCount: 2 });
  });
});

describe("索引路径投影（搜索结果用）", () => {
  const tree = build({
    rows: [
      row("tech", null, 0),
      row("web", "tech", 0),
      row("frontend", "web", 0),
      row("loose", null, 1),
    ],
    documents: [
      indexDoc("tech", { title: "技术" }),
      indexDoc("web", { title: "前端" }),
      topicDoc("frontend", ["cors"], { title: "前端笔记" }),
      topicDoc("loose", ["misc"], { title: "散落主题" }),
    ],
    sourceDocs: [sourceDoc("cors"), sourceDoc("misc")],
  });

  it("主题与来源文档都得到索引标题链，不含自身与主题", () => {
    const paths = buildIndexPathsByDocId(tree);
    expect(paths.get("frontend")).toEqual([
      { id: "tech", title: "技术" },
      { id: "web", title: "前端" },
    ]);
    expect(paths.get("cors")).toEqual([
      { id: "tech", title: "技术" },
      { id: "web", title: "前端" },
    ]);
  });

  it("未归入索引的主题没有索引路径，不伪造分类面包屑", () => {
    const paths = buildIndexPathsByDocId(tree);
    expect(paths.has("loose")).toBe(false);
    expect(paths.has("misc")).toBe(false);
  });
});
