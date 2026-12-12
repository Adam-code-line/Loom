/**
 * 文档阅读页面包屑顺序守卫。
 *
 *   npx vitest run verify/doc-breadcrumb.test.ts
 *
 * 锁住的契约：层级自上而下单调，未归入索引的主题在「主题页 → 子文档」跳转时，
 * 不出现「全部文档 / 主题」顺序置换。
 */
import { describe, expect, it } from "vitest";

import { buildDocBreadcrumb } from "../src/lib/documents/breadcrumb";

const labels = (crumbs: { label: string }[]) => crumbs.map((c) => c.label);

describe("未归入索引主题：主题页与子文档层级一致", () => {
  it("主题页：兜底容器在前，主题自身不重复显示", () => {
    const trail = buildDocBreadcrumb({
      indexTrail: [],
      topic: { id: "ctx", title: "上下文系统" },
      currentDocId: "ctx",
      currentDocTitle: "上下文系统",
      isIndex: false,
      inbox: false,
    });

    expect(labels(trail)).toEqual(["知识库", "全部文档", "上下文系统"]);
  });

  it("主题下的来源文档：兜底容器仍在主题之前，不置换", () => {
    const trail = buildDocBreadcrumb({
      indexTrail: [],
      topic: { id: "ctx", title: "上下文系统" },
      currentDocId: "impl",
      currentDocTitle: "上下文系统实现记录",
      isIndex: false,
      inbox: false,
    });

    expect(labels(trail)).toEqual([
      "知识库",
      "全部文档",
      "上下文系统",
      "上下文系统实现记录",
    ]);
  });

  it("主题与子文档的相对层级稳定：子文档比主题页只多末尾一级", () => {
    const page = buildDocBreadcrumb({
      indexTrail: [],
      topic: { id: "ctx", title: "上下文系统" },
      currentDocId: "ctx",
      currentDocTitle: "上下文系统",
      isIndex: false,
      inbox: false,
    });
    const child = buildDocBreadcrumb({
      indexTrail: [],
      topic: { id: "ctx", title: "上下文系统" },
      currentDocId: "impl",
      currentDocTitle: "实现记录",
      isIndex: false,
      inbox: false,
    });

    expect(labels(child)).toEqual([...labels(page), "实现记录"]);
  });
});

describe("已归入索引：不出现兜底容器", () => {
  it("已放置主题的子文档：知识库 → 索引 → 主题 → 文档", () => {
    const trail = buildDocBreadcrumb({
      indexTrail: [
        { id: "tech", title: "技术" },
        { id: "web", title: "前端" },
      ],
      topic: { id: "frontend", title: "前端主题" },
      currentDocId: "d1",
      currentDocTitle: "文档一",
      isIndex: false,
      inbox: false,
    });

    expect(labels(trail)).toEqual(["知识库", "技术", "前端", "前端主题", "文档一"]);
  });

  it("已放置主题页自身：主题不重复显示，仅索引链 + 标题", () => {
    const trail = buildDocBreadcrumb({
      indexTrail: [{ id: "tech", title: "技术" }],
      topic: { id: "t1", title: "主题" },
      currentDocId: "t1",
      currentDocTitle: "主题",
      isIndex: false,
      inbox: false,
    });

    expect(labels(trail)).toEqual(["知识库", "技术", "主题"]);
  });
});

describe("索引页与草稿的兜底容器", () => {
  it("根索引页没有索引链，兜底为「完整索引」", () => {
    const trail = buildDocBreadcrumb({
      indexTrail: [],
      topic: null,
      currentDocId: "root",
      currentDocTitle: "知识库索引",
      isIndex: true,
      inbox: false,
    });

    expect(labels(trail)).toEqual(["知识库", "完整索引", "知识库索引"]);
  });

  it("草稿兜底为「草稿」且不可导航", () => {
    const trail = buildDocBreadcrumb({
      indexTrail: [],
      topic: null,
      currentDocId: "draft",
      currentDocTitle: "草稿文档",
      isIndex: false,
      inbox: true,
    });

    expect(labels(trail)).toEqual(["知识库", "草稿", "草稿文档"]);
    expect(trail[1].href).toBeUndefined();
  });
});

describe("href 正确", () => {
  it("索引链项指向对应文档页，主题项指向主题页，当前项无 href", () => {
    const trail = buildDocBreadcrumb({
      indexTrail: [{ id: "tech", title: "技术" }],
      topic: { id: "t1", title: "主题" },
      currentDocId: "d1",
      currentDocTitle: "文档",
      isIndex: false,
      inbox: false,
    });

    expect(trail.map((c) => c.href)).toEqual([
      "/docs/wiki",
      "/docs/tech",
      "/docs/t1",
      undefined,
    ]);
  });
});
