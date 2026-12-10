/**
 * Wiki 导航派生回归（docs/Wiki主界面重构方案.md §十一）。
 *
 *   npx vitest run verify/wiki-navigation.test.ts
 *
 * 这里锁的是首页结构口径：空间分组、空间内分类、常用页面排序、
 * 最近更新去重与限量、分类门户选题、URL 参数合法化。
 * 任何一条变了，Wiki 首页的 Tab 数量、门户链接或右栏时间线就会说不清来源。
 */
import { describe, expect, it } from "vitest";

import {
  ALL_SPACE_KEY,
  OTHER_SPACE_KEY,
  WIKI_RAIL_MAINTENANCE_ANCHOR,
  WIKI_RAIL_PENDING_ANCHOR,
  buildRecentUpdates,
  buildSpaces,
  categoriesForSpace,
  countTopicsByStatus,
  groupCategoryPortals,
  parseWikiQuery,
  pickCommonPages,
  pickFeaturedTopics,
  spaceKeyForCategory,
  topicsForSpace,
  unfiledHref,
  wikiHref,
  wikiRailHref,
} from "../src/lib/wiki/navigation";
import type { TopicCard, TopicCategory, TopicIndex } from "../src/lib/wiki/topics";

function card(partial: Partial<TopicCard> & { id: string }): TopicCard {
  return {
    title: `主题${partial.id}`,
    lead: "",
    status: "ok",
    sourceDocIds: [],
    sourceCount: 1,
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

const categories: TopicCategory[] = [
  category("folder:p", "产品", ["a", "b", "c"]),
  category("folder:t", "技术", ["d"]),
  category("tag:随笔", "随笔", ["e"]),
];

const topics: TopicCard[] = [
  card({ id: "a", categoryKey: "folder:p", categoryName: "产品", sourceCount: 5, updatedAt: 100 }),
  card({ id: "b", categoryKey: "folder:p", categoryName: "产品", pinned: true, updatedAt: 50 }),
  card({ id: "c", categoryKey: "folder:p", categoryName: "产品", sourceCount: 2, updatedAt: 200 }),
  card({ id: "d", categoryKey: "folder:t", categoryName: "技术", sourceCount: 9, updatedAt: 10 }),
  card({ id: "e", categoryKey: "tag:随笔", categoryName: "随笔", sourceCount: 1, updatedAt: 300 }),
];

const index: TopicIndex = {
  topics,
  draftTopics: [],
  pending: [],
  unfiled: [],
  categories,
  importantTopicIds: ["d", "b"],
  stats: {
    topicCount: topics.length,
    draftCount: 0,
    coveredDocs: 0,
    totalDocs: 0,
    pendingCount: 0,
    unfiledCount: 0,
    lastCompiledAt: null,
  },
};

describe("空间分组", () => {
  it("全部 + 有主题的根目录（按数量降序）+ 其他", () => {
    const spaces = buildSpaces(categories);
    expect(spaces.map((space) => space.key)).toEqual([
      ALL_SPACE_KEY,
      "folder:p",
      "folder:t",
      OTHER_SPACE_KEY,
    ]);
    expect(spaces[0].topicCount).toBe(5);
    expect(spaces.find((space) => space.key === OTHER_SPACE_KEY)?.topicCount).toBe(1);
  });

  it("没有标签派生分类时不出现「其他」", () => {
    const spaces = buildSpaces([categories[0], categories[1]]);
    expect(spaces.some((space) => space.key === OTHER_SPACE_KEY)).toBe(false);
  });

  it("分类 key → 空间 key", () => {
    expect(spaceKeyForCategory("folder:p")).toBe("folder:p");
    expect(spaceKeyForCategory("tag:随笔")).toBe(OTHER_SPACE_KEY);
    expect(spaceKeyForCategory("uncategorized")).toBe(OTHER_SPACE_KEY);
  });

  it("空间内分类与主题", () => {
    expect(categoriesForSpace(categories, "folder:p").map((item) => item.key)).toEqual(["folder:p"]);
    expect(categoriesForSpace(categories, ALL_SPACE_KEY)).toHaveLength(3);
    expect(topicsForSpace(topics, categories, "folder:p").map((item) => item.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(topicsForSpace(topics, categories, OTHER_SPACE_KEY).map((item) => item.id)).toEqual([
      "e",
    ]);
  });
});

describe("常用页面与精选主题", () => {
  it("置顶优先，其次来源数，再按更新时间", () => {
    expect(pickCommonPages(topics, 3).map((item) => item.id)).toEqual(["b", "d", "a"]);
  });

  it("精选主题优先用重要主题，不足时用高引用补齐", () => {
    const featured = pickFeaturedTopics(index, topics, 3);
    expect(featured.map((item) => item.id)).toEqual(["d", "b", "a"]);
  });

  it("按状态计数", () => {
    expect(countTopicsByStatus(topics, "ok")).toBe(5);
  });
});

describe("更新流与分类门户", () => {
  it("按更新时间倒序、去重、限量", () => {
    const updates = buildRecentUpdates([...topics, topics[0]], 3);
    expect(updates.map((item) => item.id)).toEqual(["e", "c", "a"]);
  });

  it("每个分类一门户，卡内取置顶/高引用主题", () => {
    const portals = groupCategoryPortals(categories, topics, 2);
    expect(portals).toHaveLength(3);
    expect(portals[0].topics.map((item) => item.id)).toEqual(["b", "a"]);
  });
});

describe("URL 参数合法化", () => {
  it("缺省落到「全部」门户", () => {
    const query = parseWikiQuery({}, categories);
    expect(query).toEqual({ space: ALL_SPACE_KEY, category: undefined, view: "portal" });
  });

  it("旧链接 ?cat= 自动落到所属空间", () => {
    expect(parseWikiQuery({ cat: "tag:随笔" }, categories)).toMatchObject({
      space: OTHER_SPACE_KEY,
      category: "tag:随笔",
    });
    expect(parseWikiQuery({ cat: "folder:t" }, categories)).toMatchObject({
      space: "folder:t",
      category: "folder:t",
    });
  });

  it("非法参数回落，不抛错", () => {
    expect(parseWikiQuery({ space: "nope", cat: "nope", view: "x" }, categories)).toMatchObject({
      space: ALL_SPACE_KEY,
      category: undefined,
      view: "portal",
    });
  });

  it("view=all 合法化", () => {
    expect(parseWikiQuery({ view: "all" }, categories).view).toBe("all");
  });
});

describe("站内链接", () => {
  it("默认参数不写进 URL", () => {
    expect(wikiHref({ space: ALL_SPACE_KEY })).toBe("/docs/wiki");
    expect(wikiHref({ space: "folder:p", view: "all" })).toBe(
      "/docs/wiki?space=folder%3Ap&view=all",
    );
  });

  it("待整理用独立页，只写非默认参数", () => {
    expect(unfiledHref()).toBe("/docs/wiki/unfiled");
    expect(unfiledHref({ page: 1 })).toBe("/docs/wiki/unfiled");
    expect(unfiledHref({ q: "前端", page: 2 })).toBe(
      "/docs/wiki/unfiled?q=%E5%89%8D%E7%AB%AF&page=2",
    );
  });

  it("维护快捷组回到首页右栏锚点", () => {
    expect(wikiRailHref(WIKI_RAIL_PENDING_ANCHOR)).toBe("/docs/wiki#wiki-rail-pending");
    expect(wikiRailHref(WIKI_RAIL_MAINTENANCE_ANCHOR)).toBe(
      "/docs/wiki#wiki-rail-maintenance",
    );
  });
});
