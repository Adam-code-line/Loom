/**
 * Wiki 导航派生回归（docs/04-知识区与Wiki/索引即分区方案.md §十一）。
 *
 *   npx vitest run verify/wiki-navigation.test.ts
 *
 * 这里锁的是「索引即分区」的结构口径：分区投影（子树主题 / 来源去重 / 未归入索引）、
 * 分区内分类、常用页面排序、最近更新去重与限量、分类门户选题、URL 参数合法化
 * 与旧 `?space=` 降级。任何一条变了，分区 Tab 数量、门户链接或右栏时间线就会说不清来源。
 */
import { describe, expect, it } from "vitest";

import {
  buildIndexSections,
  buildRecentUpdates,
  categoriesInScope,
  categoryHref,
  countTopicsByStatus,
  findWikiSection,
  groupCategoryPortals,
  parseWikiQuery,
  pickCommonPages,
  pickFeaturedTopics,
  pickSectionTiles,
  pickSectionTutorials,
  SECTION_ALL_KEY,
  SECTION_UNPLACED_KEY,
  topicsInSection,
  unfiledHref,
  updatesHref,
  wikiHref,
} from "../src/lib/wiki/navigation";
import type { WikiIndexNav, WikiNavIndex } from "../src/lib/wiki/index-nav";
import type { TopicCard, TopicCategory, TopicIndex } from "../src/lib/wiki/topics";

function card(partial: Partial<TopicCard> & { id: string }): TopicCard {
  return {
    title: `主题${partial.id}`,
    lead: "",
    status: "ok",
    sourceDocIds: [],
    sourceCount: 1,
    pendingMergeDocs: [],
    pendingMergeCount: 0,
    categoryKey: "folder:p",
    categoryName: "产品",
    pinned: false,
    relatedTopicIds: [],
    updatedAt: 0,
    tags: [],
    imageCount: 0,
    imageCover: null,
    ...partial,
  };
}

function category(key: string, name: string, topicIds: string[]): TopicCategory {
  return { key, name, topicIds, docCount: topicIds.length };
}

function navIndex(
  id: string,
  title: string,
  topicCount: number,
  children: WikiNavIndex["children"],
): WikiNavIndex {
  return { kind: "index", id, title, topicCount, children };
}

const categories: TopicCategory[] = [
  category("folder:p", "产品", ["a", "b", "c"]),
  category("folder:t", "技术", ["d"]),
  category("tag:随笔", "随笔", ["e"]),
];

const topics: TopicCard[] = [
  card({
    id: "a",
    categoryKey: "folder:p",
    categoryName: "产品",
    sourceDocIds: ["doc1", "doc2"],
    sourceCount: 2,
    updatedAt: 100,
  }),
  card({
    id: "b",
    categoryKey: "folder:p",
    categoryName: "产品",
    sourceDocIds: ["doc4"],
    pinned: true,
    updatedAt: 50,
  }),
  card({
    id: "c",
    categoryKey: "folder:p",
    categoryName: "产品",
    sourceDocIds: ["doc2"],
    sourceCount: 2,
    updatedAt: 200,
  }),
  card({
    id: "d",
    categoryKey: "folder:t",
    categoryName: "技术",
    sourceDocIds: ["doc3"],
    sourceCount: 9,
    updatedAt: 10,
  }),
  card({
    id: "e",
    categoryKey: "tag:随笔",
    categoryName: "随笔",
    sourceCount: 1,
    updatedAt: 300,
  }),
];

const nav: WikiIndexNav = {
  roots: [
    navIndex("idx-tech", "技术分区", 3, [
      navIndex("idx-fe", "前端", 1, [
        { kind: "topic", id: "a", title: "主题a", sourceCount: 2 },
      ]),
      { kind: "topic", id: "c", title: "主题c", sourceCount: 2 },
      { kind: "topic", id: "d", title: "主题d", sourceCount: 9 },
    ]),
    navIndex("idx-community", "社区分区", 1, [
      { kind: "topic", id: "b", title: "主题b", sourceCount: 1 },
    ]),
  ],
  unplacedTopics: [{ kind: "topic", id: "e", title: "主题e", sourceCount: 1 }],
  indexCount: 3,
  topicCount: topics.length,
};

const sections = buildIndexSections(nav, topics);

const index: TopicIndex = {
  topics,
  draftTopics: [],
  draftCoveredTags: [],
  pending: [],
  unfiled: [],
  categories,
  importantTopicIds: ["d", "b"],
  stats: {
    topicCount: topics.length,
    draftCount: 0,
    coveredDocs: 0,
    pendingMergeDocs: 0,
    totalDocs: 0,
    pendingCount: 0,
    unfiledCount: 0,
    lastCompiledAt: null,
  },
};

describe("分区投影", () => {
  it("全部 → 根索引子树 → 未归入索引（按索引树顺序）", () => {
    expect(sections.map((section) => section.key)).toEqual([
      SECTION_ALL_KEY,
      "idx-tech",
      "idx-community",
      SECTION_UNPLACED_KEY,
    ]);
    expect(sections[0].topicCount).toBe(5);
  });

  it("子树主题集合含子索引；单父规则下互不重叠", () => {
    const tech = findWikiSection(sections, "idx-tech");
    expect([...tech.topicIds].sort()).toEqual(["a", "c", "d"]);
    expect([...findWikiSection(sections, "idx-community").topicIds]).toEqual(["b"]);
    expect([...findWikiSection(sections, SECTION_UNPLACED_KEY).topicIds]).toEqual(["e"]);
    expect(tech.indexIds.has("idx-fe")).toBe(true);
    expect(findWikiSection(sections, SECTION_UNPLACED_KEY).indexIds.size).toBe(0);
  });

  it("文档数按子树主题来源去重，不重复计同一篇", () => {
    expect(sections[0].docCount).toBe(4); // doc1..doc4（doc2 只算一次）
    expect(findWikiSection(sections, "idx-tech").docCount).toBe(3);
    expect(findWikiSection(sections, "idx-community").docCount).toBe(1);
  });

  it("瓦片保留直属结构：子索引在前，计数来自索引树", () => {
    const tech = findWikiSection(sections, "idx-tech");
    expect(tech.children.map((tile) => [tile.kind, tile.id, tile.count])).toEqual([
      ["index", "idx-fe", 1],
      ["topic", "c", 2],
      ["topic", "d", 9],
    ]);
    expect(tech.rootIndexId).toBe("idx-tech");
  });

  it("没有根索引时只有「全部」，控件可据此隐藏", () => {
    const empty = buildIndexSections(
      { roots: [], unplacedTopics: [], indexCount: 0, topicCount: 0 },
      [],
    );
    expect(empty).toHaveLength(1);
    expect(empty[0].key).toBe(SECTION_ALL_KEY);
  });

  it("非法分区 key 回落「全部」", () => {
    expect(findWikiSection(sections, "nope").key).toBe(SECTION_ALL_KEY);
  });
});

describe("分区内主题与分类", () => {
  it("按子树筛选已加载主题", () => {
    expect(topicsInSection(topics, findWikiSection(sections, "idx-tech")).map((item) => item.id))
      .toEqual(["a", "c", "d"]);
    expect(topicsInSection(topics, findWikiSection(sections, SECTION_ALL_KEY))).toHaveLength(5);
  });

  it("分类计数按当前范围重算，空分类不出现", () => {
    const scoped = categoriesInScope(
      categories,
      topicsInSection(topics, findWikiSection(sections, "idx-tech")),
    );
    expect(scoped.map((item) => [item.key, item.docCount])).toEqual([
      ["folder:p", 2],
      ["folder:t", 1],
    ]);
  });
});

describe("常用页面与精选主题", () => {
  it("置顶优先，其次来源数，再按更新时间", () => {
    expect(pickCommonPages(topics, 3).map((item) => item.id)).toEqual(["b", "d", "c"]);
  });

  it("精选主题优先用重要主题，不足时用分区内高引用补齐", () => {
    const techTopics = topicsInSection(topics, findWikiSection(sections, "idx-tech"));
    const featured = pickFeaturedTopics(index, techTopics, 3);
    expect(featured.map((item) => item.id)).toEqual(["d", "c", "a"]);
  });

  it("按状态计数", () => {
    expect(countTopicsByStatus(topics, "ok")).toBe(5);
  });
});

describe("分区门户（P2）", () => {
  it("瓦片：子索引在前，主题按置顶/来源/更新排序", () => {
    const tech = findWikiSection(sections, "idx-tech");
    const view = pickSectionTiles(tech, topics);
    expect(view.tiles.map((tile) => [tile.kind, tile.id])).toEqual([
      ["index", "idx-fe"],
      ["topic", "d"],
      ["topic", "c"],
    ]);
    expect(view.total).toBe(3);
  });

  it("瓦片上限定截：total 保留真实总数供「查看全部」", () => {
    const tech = findWikiSection(sections, "idx-tech");
    const view = pickSectionTiles(tech, topics, 2);
    expect(view.tiles.map((tile) => tile.id)).toEqual(["idx-fe", "d"]);
    expect(view.total).toBe(3);
  });

  it("瓦片封面：主题取自身 imageCover，索引取子树封面，都没有就缺省", () => {
    const tech = findWikiSection(sections, "idx-tech");
    const topicCover = {
      attachmentId: "att-topic",
      thumbUrl: "/api/attachments/att-topic?w=480",
      width: 640,
      height: 480,
    };
    const indexCover = {
      attachmentId: "att-index",
      thumbUrl: "/api/attachments/att-index?w=480",
      width: 800,
      height: 600,
    };
    const withCovers = topics.map((card) => (card.id === "d" ? { ...card, imageCover: topicCover } : card));
    const view = pickSectionTiles(tech, withCovers, 12, new Map([["idx-fe", indexCover]]));
    expect(view.tiles.map((tile) => [tile.id, tile.imageCover?.attachmentId ?? null])).toEqual([
      ["idx-fe", "att-index"],
      ["d", "att-topic"],
      ["c", null],
    ]);
  });

  it("「全部」瓦片 = 根索引；未归入索引瓦片 = 兜底主题", () => {
    const all = pickSectionTiles(findWikiSection(sections, SECTION_ALL_KEY), topics);
    expect(all.tiles.map((tile) => tile.id)).toEqual(["idx-tech", "idx-community"]);
    const unplaced = pickSectionTiles(findWikiSection(sections, SECTION_UNPLACED_KEY), topics);
    expect(unplaced.tiles.map((tile) => tile.id)).toEqual(["e"]);
  });

  it("教程只认分区来源文档 +「教程」标签，跨区不串", () => {
    const docs = [
      { id: "doc1", title: "doc1", summary: "", tags: ["教程"], updatedAt: 10 },
      { id: "doc2", title: "doc2", summary: "", tags: [], updatedAt: 30 },
      { id: "doc3", title: "doc3", summary: "", tags: ["#教程"], updatedAt: 20 },
      { id: "doc4", title: "doc4", summary: "", tags: ["教程"], updatedAt: 40 },
    ];
    const techTopics = topicsInSection(topics, findWikiSection(sections, "idx-tech"));
    // 技术分区来源 = doc1 / doc2 / doc3；带教程标签 = doc1、doc3（doc4 属社区，不串区）
    expect(pickSectionTutorials(docs, techTopics).map((doc) => doc.id)).toEqual(["doc3", "doc1"]);
  });

  it("没有来源文档时不产生教程", () => {
    expect(pickSectionTutorials([], topics)).toEqual([]);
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
    expect(portals[0].topics.map((item) => item.id)).toEqual(["b", "c"]);
  });
});

describe("URL 参数合法化", () => {
  it("缺省落到「全部」门户", () => {
    const query = parseWikiQuery({}, sections, categories);
    expect(query).toEqual({ section: SECTION_ALL_KEY, category: undefined, view: "portal" });
  });

  it("?idx= 命中根索引；非法值回落全部", () => {
    expect(parseWikiQuery({ idx: "idx-tech" }, sections, categories).section).toBe("idx-tech");
    expect(parseWikiQuery({ idx: "nope" }, sections, categories).section).toBe(SECTION_ALL_KEY);
  });

  it("旧 ?space= 忽略并带回 legacySpace（D7 降级留痕）", () => {
    const query = parseWikiQuery({ space: "folder:p", cat: "folder:t" }, sections, categories);
    expect(query).toMatchObject({
      section: SECTION_ALL_KEY,
      category: "folder:t",
      legacySpace: "folder:p",
    });
  });

  it("非法 cat 回落，不抛错", () => {
    expect(parseWikiQuery({ cat: "nope", view: "x" }, sections, categories)).toMatchObject({
      section: SECTION_ALL_KEY,
      category: undefined,
      view: "portal",
    });
  });

  it("view=all 合法化", () => {
    expect(parseWikiQuery({ view: "all" }, sections, categories).view).toBe("all");
  });
});

describe("站内链接", () => {
  it("默认参数不写进 URL", () => {
    expect(wikiHref({})).toBe("/docs/wiki");
    expect(wikiHref({ section: SECTION_ALL_KEY })).toBe("/docs/wiki");
    expect(wikiHref({ section: "idx-tech", view: "all" })).toBe(
      "/docs/wiki?idx=idx-tech&view=all",
    );
  });

  it("分类页链接带分区，状态筛选与分区可共存", () => {
    expect(categoryHref("tag:随笔", { section: "idx-tech" })).toBe(
      "/docs/wiki/c/tag%3A%E9%9A%8F%E7%AC%94?idx=idx-tech",
    );
    expect(categoryHref("folder:p", { section: "idx-tech", status: "stale" })).toBe(
      "/docs/wiki/c/folder%3Ap?idx=idx-tech&status=stale",
    );
  });

  it("独立页链接只写非默认参数", () => {
    expect(updatesHref()).toBe("/docs/wiki/updates");
    expect(updatesHref({ section: "idx-tech", category: "folder:p" })).toBe(
      "/docs/wiki/updates?idx=idx-tech&cat=folder%3Ap",
    );
    expect(updatesHref({ section: "idx-tech", category: "folder:p", level: "doc" })).toBe(
      "/docs/wiki/updates?idx=idx-tech&cat=folder%3Ap&level=doc",
    );
    expect(unfiledHref()).toBe("/docs/wiki/unfiled");
    expect(unfiledHref({ page: 1 })).toBe("/docs/wiki/unfiled");
    expect(unfiledHref({ q: "前端", page: 2, section: "idx-tech" })).toBe(
      "/docs/wiki/unfiled?q=%E5%89%8D%E7%AB%AF&page=2&idx=idx-tech",
    );
  });
});
