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
  narrowDocIds,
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

  it("已转正是 inbox:false，草稿是 inbox:true；已转正还排除被并页（重定向）", () => {
    const published = publishedListWhere(scope) as Record<string, unknown>;
    const draft = draftListWhere(scope) as Record<string, unknown>;
    expect(published.inbox).toBe(false);
    expect(draft.inbox).toBe(true);
    // 合并方案 §4.5.8：被并页对任何列表都不可见；草稿列表虽不可能含被并页，也共用 scope 谓词。
    expect(published.mergedIntoDocId).toBeNull();
    expect(draft.mergedIntoDocId).toBeNull();
    const { inbox: _p, mergedIntoDocId: _pm, ...publishedRest } = published;
    const { inbox: _d, mergedIntoDocId: _dm, ...draftRest } = draft;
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

  it("空目录列表 / 空查询条件不产生多余过滤（只多一条被并页排除）", () => {
    const where = publishedListWhere({ ownerId: "u1", folderIds: [] }) as Record<string, unknown>;
    expect(where).toEqual({ ownerId: "u1", inbox: false, mergedIntoDocId: null });
    expect(publishedListWhere({ ownerId: "u1", folderIds: null })).toEqual({
      ownerId: "u1",
      inbox: false,
      mergedIntoDocId: null,
    });
  });

  it("无文件夹（unfiled）= folderId 为空，可与标签 / 类型叠加", () => {
    const where = publishedListWhere({ ownerId: "u1", unfiled: true }) as Record<string, unknown>;
    expect(where.folderId).toBeNull();
    const combined = publishedListWhere({
      ownerId: "u1",
      unfiled: true,
      tag: "前端",
      docKind: "note",
    }) as Record<string, unknown>;
    expect(combined.folderId).toBeNull();
    expect(combined.tags).toEqual({ contains: '"前端"' });
    expect(combined.docKind).toBe("note");
    // 草稿口径同样生效：无文件夹筛选不只管已转正列表。
    expect((draftListWhere({ ownerId: "u1", unfiled: true }) as Record<string, unknown>).folderId).toBeNull();
  });
});

describe("架构守卫：列表页不再自拼口径", () => {
  const PAGE = join("src", "app", "docs", "all", "page.tsx");

  it("/docs/all 不直接查 document 表，也不手写 inbox 条件", () => {
    const source = readFileSync(PAGE, "utf8");
    expect(source).not.toContain("prisma.document");
    expect(source).not.toMatch(/inbox:\s*(true|false)/);
    // 无文件夹口径也在读模型里：页面只传 unfiled，不自己拼 folderId: null。
    expect(source).not.toMatch(/folderId:\s*null/);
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

describe("术语守卫：文件夹侧叫「无文件夹」，「未归档」只归知识轴", () => {
  // 2026-12-17 拍板（方案 C）：文件夹 = 收纳轴，主题覆盖 = 知识轴，两轴解耦
  // （索引即分区方案既定决策）。纯文件夹侧文件不得出现「未归档」；
  // 双轴文件（列表页/卡片/行）允许知识轴徽标用「未归档」，但文件夹回退
  // 文案必须是「无文件夹」。reader-nav.ts 不在此列：它的「未归档」是主题轴投影。
  const PURE_FOLDER_FILES = [
    join("src", "components", "docs", "FolderTree.tsx"),
    join("src", "lib", "documents", "list.ts"),
    join("src", "lib", "retrieval", "recall.ts"),
  ];
  const DUAL_AXIS_FILES = [
    join("src", "components", "docs", "DocCardGrid.tsx"),
    join("src", "components", "docs", "DocList.tsx"),
  ];

  it.each(PURE_FOLDER_FILES)("%s 不出现「未归档」", (file) => {
    expect(readFileSync(file, "utf8")).not.toContain("未归档");
  });

  it.each(DUAL_AXIS_FILES)("%s 文件夹回退文案是「无文件夹」", (file) => {
    const source = readFileSync(file, "utf8");
    expect(source).toContain("无文件夹");
    // 文件夹回退的字面量必须是「无文件夹」；知识轴徽标（JSX 文本「未归档」）不受限。
    expect(source).not.toContain(': "未归档"');
    expect(source).not.toContain('? "未归档"');
  });

  it("/docs/all 文件夹标题回退是「无文件夹文档」，知识轴标题才用「未归档」", () => {
    const source = readFileSync(join("src", "app", "docs", "all", "page.tsx"), "utf8");
    expect(source).toContain('? "无文件夹文档"');
    expect(source).toContain('? "未归档文档"');
  });
});

describe("知识轴覆盖联动（2026-12-17 完整版）", () => {
  it("/docs/all 的覆盖集合只认 TopicIndex，不在页面做第二份判定", () => {
    const source = readFileSync(join("src", "app", "docs", "all", "page.tsx"), "utf8");
    expect(source).toContain("loadTopicIndex");
    expect(source).toContain("topicBundle.index.unfiled");
    expect(source).not.toContain("computePendingMerge");
  });

  it("Wiki 折叠条「去全部文档」落到同一筛选态", () => {
    const source = readFileSync(join("src", "components", "wiki", "UnfiledDisclosure.tsx"), "utf8");
    expect(source).toContain('href="/docs/all?coverage=unfiled"');
  });

  it("类型/覆盖筛选入口唯一：左栏快捷筛选组，顶部 chips 已退役", () => {
    const source = readFileSync(join("src", "app", "docs", "all", "page.tsx"), "utf8");
    expect(source).toContain("快捷筛选");
    expect(source).toContain("QuickFilters");
    expect(source).not.toContain("KIND_CHIPS");
  });

  it("docIds 集合过滤：空数组 = 命中 0 篇，不是不限", () => {
    const empty = publishedListWhere({ ownerId: "u1", docIds: [] }) as Record<string, unknown>;
    expect(empty.id).toEqual({ in: [] });
    const some = publishedListWhere({ ownerId: "u1", docIds: ["d1", "d2"] }) as Record<
      string,
      unknown
    >;
    expect(some.id).toEqual({ in: ["d1", "d2"] });
    // 不传 = 不限：where 里不出现 id 条件。
    expect(publishedListWhere({ ownerId: "u1" })).not.toHaveProperty("id");
  });
});

describe("faceted 计数与空态诊断（2026-12-17）", () => {
  it("narrowDocIds：无检索词不限；检索词与派生集合求交；空交集仍是 0 篇", () => {
    expect(narrowDocIds(undefined, null)).toBeUndefined();
    expect(narrowDocIds(["d1"], null)).toEqual(["d1"]);
    expect(narrowDocIds(undefined, ["d1", "d2"])).toEqual(["d1", "d2"]);
    expect(narrowDocIds(["d1", "d2"], ["d2", "d3"])).toEqual(["d2"]);
    expect(narrowDocIds(["d1"], ["d2"])).toEqual([]);
    expect(narrowDocIds([], ["d1"])).toEqual([]);
  });

  it("计数口径在读模型：类型行忽略自身选择，覆盖行吃类型筛选", () => {
    const source = readFileSync(join("src", "lib", "documents", "list.ts"), "utf8");
    expect(source).toContain("export async function loadQuickFilterCounts");
    // 类型行计数去掉 docKind 自身；覆盖行保留 scope（含 docKind）只换 docIds。
    expect(source).toMatch(/kindScope[\s\S]{0,120}docKind: undefined/);
    expect(source).toContain("narrowDocIds(unfiledIds, hitIds)");
    // 检索词走与主列表同一 where 源，不在计数里另拼一份检索条件。
    const search = readFileSync(join("src", "lib", "retrieval", "recall.ts"), "utf8");
    expect(search).toContain("function searchWhereSql");
    expect(search).toContain("export async function searchAllDocumentIds");
  });

  it("页面角标用组合计数，组合 0 灰态禁用、全局 0 才隐藏", () => {
    const source = readFileSync(join("src", "app", "docs", "all", "page.tsx"), "utf8");
    expect(source).toContain("loadQuickFilterCounts(scope, q, [...topicUnfiledIds])");
    expect(source).toContain("comboByKind={quickCounts.byKind}");
    expect(source).toContain("comboUnfiled={quickCounts.unfiled}");
    expect(source).toContain("row.globalCount > 0");
    expect(source).toContain("row.active || row.count > 0");
    expect(source).toContain("叠加当前筛选后为 0 篇");
  });

  it("空态诊断：就地 chips + 互斥说明 + 清除全部筛选；chips 与摘要条共用组件", () => {
    const source = readFileSync(join("src", "app", "docs", "all", "page.tsx"), "utf8");
    expect(source).toContain("这个筛选组合下没有文档");
    expect(source).toContain("类型一次只生效一个；未归档可与类型叠加");
    expect(source).toContain("清除全部筛选");
    expect(source).toContain("function ActiveFilterChips");
    // 同一份 chips 语法两处消费，不允许摘要条再留一份手写 chip。
    expect(source.match(/<ActiveFilterChips/g)).toHaveLength(2);
    expect(source).not.toContain("这个范围内没有文档");
  });
});
