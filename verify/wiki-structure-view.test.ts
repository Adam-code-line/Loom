/**
 * 索引结构工作台视图模型回归
 * （docs/04-知识区与Wiki/索引树可视化维护与自动归位方案.md §五）。
 *
 *   npx vitest run verify/wiki-structure-view.test.ts
 *
 * 锁的是「工作台看到的结构 = 统一树」：父子、顺序、路径、锁定与来源元数据
 * 必须原样透传；一旦视图模型自己重排或补节点，拖拽 / 移动菜单会写错父级。
 */
import { describe, expect, it } from "vitest";

import { INDEX_DOC_KIND, TOPIC_DOC_KIND } from "../src/lib/documents/taxonomy";
import {
  buildWikiIndexTree,
  type WikiNavigationRow,
  type WikiNodeDocument,
} from "../src/lib/wiki/index-tree";
import {
  buildStructureHealth,
  buildWikiStructureView,
  isStructureDescendant,
  structureNodeMap,
  structureSiblings,
} from "../src/lib/wiki/index-structure";

const indexDoc = (
  id: string,
  title: string,
  overrides: Partial<WikiNodeDocument> = {},
): WikiNodeDocument => ({
  id,
  title,
  docKind: INDEX_DOC_KIND,
  inbox: false,
  pinned: false,
  updatedAt: 0,
  sourceDocIds: [],
  ...overrides,
});

const topicDoc = (
  id: string,
  title: string,
  sourceDocIds: string[] = [],
): WikiNodeDocument => ({
  id,
  title,
  docKind: TOPIC_DOC_KIND,
  inbox: false,
  pinned: false,
  updatedAt: 0,
  sourceDocIds,
});

const row = (
  documentId: string,
  parentId: string | null,
  position = 0,
  overrides: Partial<WikiNavigationRow> = {},
): WikiNavigationRow => ({ documentId, parentId, position, ...overrides });

function buildView() {
  const tree = buildWikiIndexTree({
    rows: [
      row("tech", null, 0, { locked: true, managedBy: "manual" }),
      row("web", "tech", 0, { managedBy: "auto" }),
      row("react", "web", 0),
    ],
    documents: [
      indexDoc("tech", "技术"),
      indexDoc("web", "前端"),
      topicDoc("react", "React", ["p1"]),
      topicDoc("misc", "杂项", ["p2"]),
    ],
    sourceDocs: [
      { id: "p1", title: "React 文档", updatedAt: 0 },
      { id: "p2", title: "杂项文档", updatedAt: 0 },
    ],
  });
  return { tree, view: buildWikiStructureView(tree) };
}

describe("结构工作台视图模型", () => {
  it("父子、顺序与路径原样沿用统一树", () => {
    const { view } = buildView();

    expect(view.roots.map((node) => node.id)).toEqual(["tech"]);
    const tech = view.roots[0];
    const web = tech.children[0];
    const react = web.children[0];

    expect(tech).toMatchObject({
      kind: "index",
      parentId: null,
      placed: true,
      locked: true,
      managedBy: "manual",
      count: 0,
      totalCount: 1,
    });
    expect(web).toMatchObject({
      kind: "index",
      parentId: "tech",
      managedBy: "auto",
    });
    expect(react).toMatchObject({
      kind: "topic",
      parentId: "web",
      count: 1,
    });
    expect(view.pathById.react).toEqual(["技术", "前端", "React"]);
  });

  it("未归入主题进入独立收件箱，不伪造父级", () => {
    const { view } = buildView();

    expect(view.unplaced.map((node) => node.id)).toEqual(["misc"]);
    expect(view.unplaced[0]).toMatchObject({
      kind: "topic",
      parentId: null,
      placed: false,
      locked: false,
    });
    expect(view.stats.unplacedTopicCount).toBe(1);
  });

  it("移动菜单选项按先序给出完整标题路径", () => {
    const { view } = buildView();

    expect(view.indexOptions).toEqual([
      { id: "tech", title: "技术", depth: 0, path: "技术" },
      { id: "web", title: "前端", depth: 1, path: "技术 / 前端" },
    ]);
  });

  it("兄弟与子孙判定复用同一份父子关系", () => {
    const { view } = buildView();
    const map = structureNodeMap(view);

    expect(map.size).toBe(4);
    expect(structureSiblings(view, "react", map).map((node) => node.id)).toEqual([
      "react",
    ]);
    expect(structureSiblings(view, "tech", map).map((node) => node.id)).toEqual([
      "tech",
    ]);
    expect(isStructureDescendant("web", "tech", map)).toBe(true);
    expect(isStructureDescendant("tech", "web", map)).toBe(false);
    expect(isStructureDescendant("misc", "tech", map)).toBe(false);
  });
});

describe("结构体检（§七 L2 只读口径）", () => {
  it("健康结构返回空数组", () => {
    const { view } = buildView();
    expect(buildStructureHealth(view)).toEqual([]);
  });

  it("空索引给出清理建议并带可定位节点", () => {
    const view = buildWikiStructureView(
      buildWikiIndexTree({
        rows: [row("empty", null)],
        documents: [indexDoc("empty", "空栏目")],
        sourceDocs: [],
      }),
    );
    const issues = buildStructureHealth(view);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      kind: "empty_index",
      nodeId: "empty",
    });
  });

  it("同名索引给出合并提示（忽略大小写与空白差异）", () => {
    const view = buildWikiStructureView(
      buildWikiIndexTree({
        rows: [row("a", null, 0), row("b", null, 1), row("topic-a", "a")],
        documents: [
          indexDoc("a", "技术"),
          indexDoc("b", " 技术 "),
          topicDoc("topic-a", "主题", ["s1"]),
        ],
        sourceDocs: [{ id: "s1", title: "来源", updatedAt: 0 }],
      }),
    );
    const issues = buildStructureHealth(view);
    expect(issues.map((issue) => issue.kind)).toContain("duplicate_title");
    expect(issues.find((issue) => issue.kind === "duplicate_title")?.nodeId).toBe("a");
  });

  it("未归入达到阈值才提示整理", () => {
    const view = buildWikiStructureView(
      buildWikiIndexTree({
        rows: [],
        documents: [topicDoc("t1", "一"), topicDoc("t2", "二"), topicDoc("t3", "三")],
        sourceDocs: [],
      }),
    );
    const issues = buildStructureHealth(view);
    expect(issues.map((issue) => issue.kind)).toEqual(["unplaced_backlog"]);
    expect(issues[0].nodeId).toBeUndefined();
  });

  it("根索引过多提示收拢", () => {
    const ids = Array.from({ length: 9 }, (_, i) => `index-${i}`);
    const view = buildWikiStructureView(
      buildWikiIndexTree({
        rows: ids.map((id, i) => row(id, null, i)),
        documents: ids.map((id) => indexDoc(id, id)),
        sourceDocs: [],
      }),
    );
    const issues = buildStructureHealth(view);
    expect(issues.some((issue) => issue.kind === "root_spread")).toBe(true);
  });
});
