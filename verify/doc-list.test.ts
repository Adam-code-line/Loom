/**
 * 文档列表读模型的契约测试（领域口径单一来源修复方案 §5.3）。
 *
 *   npx vitest run verify/doc-list.test.ts
 *
 * 三层：
 *   1. **标签聚合**：相同标签串折叠后再累加，坏 JSON 不抛错；
 *   2. **where 组合**：目录 / 标签 / 类型条件只拼一份，已转正与草稿只差 `inbox`；
 *   3. **架构守卫**：`/docs/all` 页面不得再直接 `prisma.document.*` 或手写 `inbox: false`。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  aggregateTagFacets,
  draftListWhere,
  publishedListWhere,
  type DocListScope,
} from "../src/lib/documents/list";

describe("标签聚合", () => {
  it("相同标签串先折叠再累加，按文档数降序，默认截 16 个", () => {
    const facets = aggregateTagFacets([
      { tags: '["前端","设计"]', count: 2 },
      { tags: '["前端"]', count: 3 },
      { tags: "[]", count: 10 },
    ]);
    expect(facets).toEqual([
      ["前端", 5],
      ["设计", 2],
    ]);
  });

  it("坏 JSON 与空值按空数组处理，不影响其它标签", () => {
    expect(
      aggregateTagFacets([
        { tags: "{坏掉的", count: 4 },
        { tags: '["a"]', count: 1 },
      ]),
    ).toEqual([["a", 1]]);
  });

  it("limit 只截展示数量，不改变计数", () => {
    const groups = Array.from({ length: 20 }, (_, index) => ({
      tags: JSON.stringify([`t${index}`]),
      count: 1,
    }));
    const facets = aggregateTagFacets(groups, 5);
    expect(facets).toHaveLength(5);
  });
});

describe("where 组合：已转正与草稿只差 inbox", () => {
  const scope: DocListScope = {
    ownerId: "u1",
    folderIds: ["f1", "f2"],
    tag: "前端",
    docKind: "note",
  };

  it("已转正是 inbox:false，草稿是 inbox:true，其余条件完全一致", () => {
    const published = publishedListWhere(scope) as Record<string, unknown>;
    const draft = draftListWhere(scope) as Record<string, unknown>;
    expect(published.inbox).toBe(false);
    expect(draft.inbox).toBe(true);
    const { inbox: _p, ...publishedRest } = published;
    const { inbox: _d, ...draftRest } = draft;
    expect(publishedRest).toEqual(draftRest);
  });

  it("目录 / 标签 / 类型条件与页面旧实现一致", () => {
    const where = publishedListWhere(scope) as Record<string, unknown>;
    expect(where.ownerId).toBe("u1");
    expect(where.folderId).toEqual({ in: ["f1", "f2"] });
    // 标签带引号匹配：不带引号 `a` 会命中 `ab`。
    expect(where.tags).toEqual({ contains: '"前端"' });
    expect(where.docKind).toBe("note");
  });

  it("空目录列表 / 空查询条件不产生多余过滤", () => {
    const where = publishedListWhere({ ownerId: "u1", folderIds: [] }) as Record<string, unknown>;
    expect(where).toEqual({ ownerId: "u1", inbox: false });
    expect(publishedListWhere({ ownerId: "u1", folderIds: null })).toEqual({
      ownerId: "u1",
      inbox: false,
    });
  });
});

describe("架构守卫：列表页不再自拼口径", () => {
  const PAGE = join("src", "app", "docs", "all", "page.tsx");

  it("/docs/all 不直接查 document 表，也不手写 inbox 条件", () => {
    const source = readFileSync(PAGE, "utf8");
    expect(source).not.toContain("prisma.document");
    expect(source).not.toMatch(/inbox:\s*(true|false)/);
    expect(source).not.toContain("searchDocumentIds");
    // 必须消费共享读模型。
    expect(source).toContain("@/lib/documents/list");
  });
});

describe("API 读路径草稿口径（主流程审查 M6）", () => {
  const ROUTE = join("src", "app", "api", "documents", "route.ts");

  it("GET /api/documents 走共享读模型；默认 exclude，inbox=all 才含草稿", () => {
    const source = readFileSync(ROUTE, "utf8");
    expect(source).toContain("loadDocListPage(");
    expect(source).toContain('get("inbox") === "all"');
    // 草稿口径的唯一开关在读模型里，路由不再自己拼 where。
    expect(source).not.toContain("searchDocumentIds");
  });

  it("「含草稿」的消费方显式传参：对话侧栏与命令面板", () => {
    const sidebar = readFileSync(
      join("src", "components", "chat", "DocSidebarContent.tsx"),
      "utf8",
    );
    const palette = readFileSync(
      join("src", "components", "layout", "CommandPalette.tsx"),
      "utf8",
    );
    expect(sidebar).toContain('documentsKey(keyword, "all")');
    expect(sidebar).toContain('fetchDocuments(keyword, signal, "all")');
    expect(sidebar).toContain("含草稿");
    expect(palette).toContain("/api/documents?inbox=all");
  });
});
