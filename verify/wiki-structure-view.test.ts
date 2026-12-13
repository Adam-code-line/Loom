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
