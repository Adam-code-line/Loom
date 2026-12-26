/**
 * 知识回流更新流（F1）纯口径守卫：层级 / 类型穷尽映射、导航审计 → 更新流映射、
 * 主题页小节级 diff、要点摘要、同页聚合与「自你上次来」分组。
 *
 * 对应 docs/00-总览与理念/第二大脑能力补全方案.md §三 F1。
 */
import { describe, expect, it } from "vitest";

import {
  WIKI_INDEX_ACTION_TO_KIND,
  WIKI_INDEX_ACTIONS,
  WIKI_NAV_SOURCES,
  WIKI_NAV_SOURCE_TO_VIA,
  WIKI_UPDATE_KINDS,
  WIKI_UPDATE_KINDS_BY_LEVEL,
  WIKI_UPDATE_KIND_LABELS,
  WIKI_UPDATE_KIND_LEVEL,
  WIKI_UPDATE_LEVELS,
  WIKI_UPDATE_LEVEL_LABELS,
  WIKI_UPDATE_VIAS,
  buildTopicUpdateDetail,
  dayKeyOf,
  describeWikiUpdateCounts,
  diffSourceIds,
  diffTopicContent,
  emptyWikiUpdateCounts,
  formatWikiUpdateLine,
  groupSinceLastVisit,
  isInDayRange,
  mapIndexChangeKind,
  mergeWikiUpdateDetail,
  parseDayKey,
  parseTopicSections,
  parseWikiUpdateDetail,
  summarizeUpdateCounts,
  summarizeWikiUpdate,
  type WikiUpdateEntry,
} from "../src/lib/wiki/updates-pure";
import {
  WIKI_SECTION_UPDATE_LIMITS,
  buildWikiSectionUpdates,
  newUpdateIdsOf,
  selectUpdateFeed,
  toRecentUpdateItem,
  topicStatusMapOf,
} from "../src/lib/wiki/updates-view";

describe("更新流枚举穷尽映射", () => {
  it("层级顺序是 索引 → 主题页 → 文档", () => {
    expect(WIKI_UPDATE_LEVELS).toEqual(["index", "topic", "doc"]);
  });

  it("每个类型都归属且只归属一个层级，层级列表与 kind 表一一对应", () => {
    const fromLevels = WIKI_UPDATE_LEVELS.flatMap((level) => [...WIKI_UPDATE_KINDS_BY_LEVEL[level]]);
    expect([...fromLevels].sort()).toEqual([...WIKI_UPDATE_KINDS].sort());
    for (const kind of WIKI_UPDATE_KINDS) {
      const level = WIKI_UPDATE_KIND_LEVEL[kind];
      expect(WIKI_UPDATE_KINDS_BY_LEVEL[level]).toContain(kind);
      expect(WIKI_UPDATE_KIND_LABELS[kind].length).toBeGreaterThan(0);
    }
    for (const level of WIKI_UPDATE_LEVELS) {
      expect(WIKI_UPDATE_LEVEL_LABELS[level].length).toBeGreaterThan(0);
    }
  });

  it("导航来源全部映射到 via", () => {
    for (const source of WIKI_NAV_SOURCES) {
      expect(WIKI_UPDATE_VIAS).toContain(WIKI_NAV_SOURCE_TO_VIA[source]);
    }
  });
});

describe("导航审计 → 更新流映射（Q5：整理动作不进更新流）", () => {
  it("create-index → 索引级 index_created", () => {
    expect(mapIndexChangeKind("create-index", "index")).toBe("index_created");
    expect(mapIndexChangeKind("create-index", "synthesis")).toBeNull();
  });

  it("place / move / remove 只对主题页产生更新", () => {
    expect(mapIndexChangeKind("place", "synthesis")).toBe("topic_placed");
    expect(mapIndexChangeKind("move", "synthesis")).toBe("topic_placed");
    expect(mapIndexChangeKind("remove", "synthesis")).toBe("topic_removed");
    expect(mapIndexChangeKind("place", "index")).toBeNull();
    expect(mapIndexChangeKind("move", "index")).toBeNull();
    expect(mapIndexChangeKind("remove", "index")).toBeNull();
  });

  it("整理动作（reorder / lock / unlock / undo）一律不进更新流", () => {
    for (const action of ["reorder", "lock", "unlock", "undo"] as const) {
      expect(WIKI_INDEX_ACTION_TO_KIND[action]).toEqual({ topic: null, index: null });
      expect(mapIndexChangeKind(action, "synthesis")).toBeNull();
      expect(mapIndexChangeKind(action, "index")).toBeNull();
    }
  });

  it("未知动作 / 未知类型降级为 null", () => {
    expect(mapIndexChangeKind("rename", "synthesis")).toBeNull();
    expect(mapIndexChangeKind("place", "note")).toBeNull();
    expect(mapIndexChangeKind("place", null)).toBeNull();
    expect(WIKI_INDEX_ACTIONS).toHaveLength(8);
  });
});

describe("主题页小节解析与 diff", () => {
  const before = [
    "# 主题标题",
    "",
    "一段导语。",
    "",
    "## 结论",
    "旧结论。",
    "",
    "## 依据",
    "- 依据 A",
    "",
    "## 待确认",
    "待确认项。",
    "",
    "## 相关主题",
    "- 旧主题",
  ].join("\n");

  it("按 ## 切分，导语去掉首行 H1，空小节不返回", () => {
    const sections = parseTopicSections(before);
    expect(sections.map((s) => s.name)).toEqual(["导语", "结论", "依据", "待确认", "相关主题"]);
    expect(sections[0].body).toBe("一段导语。");
  });

  it("代码围栏里的 ## 不算小节标题", () => {
    const content = "## 结论\n```md\n## 不是标题\n```\n";
    const sections = parseTopicSections(content);
    expect(sections.map((s) => s.name)).toEqual(["结论"]);
    expect(sections[0].body).toContain("## 不是标题");
  });

  it("空小节（只有标题没正文）忽略", () => {
    const sections = parseTopicSections("## 结论\n\n## 依据\n有内容\n");
    expect(sections.map((s) => s.name)).toEqual(["依据"]);
  });

  it("识别改动 / 新增 / 删除的小节，顺序按约定（结论 → 依据 → 待确认 → 相关主题）", () => {
    const after = [
      "# 主题标题",
      "",
      "一段导语。",
      "",
      "## 结论",
      "新结论。",
      "",
      "## 依据",
      "- 依据 A",
      "- 依据 B",
      "",
      "## 相关主题",
      "- 旧主题",
    ].join("\n");
    const diff = diffTopicContent(before, after);
    expect(diff.changedSections).toEqual(["结论", "依据"]);
    expect(diff.addedSections).toEqual([]);
    expect(diff.removedSections).toEqual(["待确认"]);
  });

  it("只有空白差异不算改动", () => {
    const after = before.replace("- 依据 A", "- 依据 A   ") + "\n\n";
    const diff = diffTopicContent(before, after);
    expect(diff).toEqual({ changedSections: [], addedSections: [], removedSections: [] });
  });

  it("新增小节进入 addedSections", () => {
    const after = `${before}\n\n## 实施记录\n- 第一条\n`;
    const diff = diffTopicContent(before, after);
    expect(diff.addedSections).toEqual(["实施记录"]);
    expect(diff.changedSections).toEqual([]);
  });
});

describe("来源 diff 与主题页更新要点", () => {
  it("来源集合差保序去重、忽略空白", () => {
    expect(diffSourceIds(["doc_a", " doc_b ", ""], ["doc_b", "doc_c", "doc_a"])).toEqual({
      addedSourceIds: ["doc_c"],
      removedSourceIds: [],
    });
    expect(diffSourceIds(["doc_a", "doc_b"], ["doc_b"])).toEqual({
      addedSourceIds: [],
      removedSourceIds: ["doc_a"],
    });
  });

  it("无实质变化返回 null（不写日志）", () => {
    const snap = { title: "主题", content: "## 结论\n内容\n", sourceDocIds: ["doc_a"] };
    expect(buildTopicUpdateDetail({ before: snap, after: { ...snap }, via: "manual" })).toBeNull();
  });

  it("只改标题也产出要点（renamed）", () => {
    const detail = buildTopicUpdateDetail({
      before: { title: "旧标题", content: "## 结论\n内容\n", sourceDocIds: [] },
      after: { title: "新标题", content: "## 结论\n内容\n", sourceDocIds: [] },
      via: "manual",
    });
    expect(detail).toMatchObject({ via: "manual", renamed: true });
    expect(detail?.changedSections).toBeUndefined();
  });

  it("小节改动 + 来源增减一起记录", () => {
    const detail = buildTopicUpdateDetail({
      before: {
        title: "主题",
        content: "## 结论\n旧\n\n## 依据\n依据\n",
        sourceDocIds: ["doc_a", "doc_b"],
      },
      after: {
        title: "主题",
        content: "## 结论\n新\n\n## 依据\n依据\n",
        sourceDocIds: ["doc_b", "doc_c", "doc_d"],
      },
      via: "proposal",
    });
    expect(detail).toEqual({
      via: "proposal",
      renamed: false,
      changedSections: ["结论"],
      addedSourceIds: ["doc_c", "doc_d"],
      removedSourceIds: ["doc_a"],
    });
  });
});

describe("要点摘要", () => {
  it("编译更新：小节 + 来源", () => {
    const summary = summarizeWikiUpdate("topic_compiled", {
      changedSections: ["结论", "依据"],
      addedSourceIds: ["doc_a", "doc_b"],
    });
    expect(summary).toBe("结论、依据 有改动 · 来源 +2");
    expect(formatWikiUpdateLine("topic_compiled", summary)).toBe(
      "编译更新 · 结论、依据 有改动 · 来源 +2",
    );
  });

  it("新增小节 / 删除小节 / 改名一起展示", () => {
    const summary = summarizeWikiUpdate("topic_edited", {
      addedSections: ["待确认"],
      removedSections: ["相关主题"],
      renamed: true,
    });
    expect(summary).toBe("新增 待确认 · 删除 相关主题 · 标题更新");
  });

  it("没有可展示要点时回落「内容已更新」", () => {
    expect(summarizeWikiUpdate("topic_edited", {})).toBe("内容已更新");
  });

  it("结构类：归位 / 移动 / 移出带索引标题", () => {
    expect(
      summarizeWikiUpdate("topic_placed", { via: "manual", toParentId: "idx" }, { parentTitle: "产品索引" }),
    ).toBe("归入《产品索引》");
    expect(
      summarizeWikiUpdate(
        "topic_placed",
        { via: "auto", fromParentId: "a", toParentId: "b" },
        { parentTitle: "B 索引", fromParentTitle: "A 索引" },
      ),
    ).toBe("自动归入：从《A 索引》移到《B 索引》");
    expect(
      summarizeWikiUpdate("topic_removed", { via: "manual", fromParentId: "a" }, { fromParentTitle: "A 索引" }),
    ).toBe("原属《A 索引》");
  });

  it("索引更新：导语 / 正文 / 标题", () => {
    expect(summarizeWikiUpdate("index_edited", { via: "intro" })).toBe("导语已更新");
    expect(
      summarizeWikiUpdate("index_edited", { via: "manual", contentChanged: true, renamed: true }),
    ).toBe("正文已更新 · 标题更新");
  });

  it("主题页来源变更区分自动并入 / 撤销 / 提案", () => {
    expect(
      summarizeWikiUpdate("topic_sources_changed", { via: "auto_merge", addedSourceIds: ["doc_a"] }),
    ).toBe("自动并入 1 篇来源");
    expect(
      summarizeWikiUpdate("topic_sources_changed", { via: "auto_undo", removedSourceIds: ["doc_a"] }),
    ).toBe("撤销自动并入 1 篇来源");
    expect(
      summarizeWikiUpdate("topic_sources_changed", {
        via: "proposal",
        addedSourceIds: ["doc_a"],
        removedSourceIds: ["doc_b"],
      }),
    ).toBe("提案更新来源 · 来源 +1 -1");
  });

  it("文档级：渠道标签与正文更新来源", () => {
    expect(formatWikiUpdateLine("doc_added", summarizeWikiUpdate("doc_added", { channel: "clip" }))).toBe(
      "新增文档 · 网页剪藏",
    );
    expect(summarizeWikiUpdate("doc_added", { channel: "conversation" })).toBe("对话定稿");
    expect(summarizeWikiUpdate("doc_edited", { via: "proposal" })).toBe("AI 提案");
    expect(summarizeWikiUpdate("doc_edited", { via: "manual" })).toBe("");
    expect(formatWikiUpdateLine("doc_edited", "")).toBe("更新文档");
  });

  it("主题页新建：提案 / 草稿转正 / 手动", () => {
    expect(summarizeWikiUpdate("topic_created", { via: "proposal" })).toBe("AI 提案");
    expect(summarizeWikiUpdate("topic_created", { channel: "promoted" })).toBe("草稿转正");
    expect(summarizeWikiUpdate("topic_created", { via: "manual" })).toBe("");
  });
});

describe("详情解析与同页聚合", () => {
  it("坏 JSON / 非对象 → 空对象；非法字段被丢弃", () => {
    expect(parseWikiUpdateDetail("{bad")).toEqual({});
    expect(parseWikiUpdateDetail("[]")).toEqual({});
    expect(
      parseWikiUpdateDetail(
        JSON.stringify({
          via: "nope",
          channel: "clip",
          renamed: "yes",
          changedSections: ["结论", 3, ""],
          bonus: 1,
        }),
      ),
    ).toEqual({ channel: "clip", changedSections: ["结论"] });
  });

  it("同页窗口合并：小节 / 来源取并集，标记取或，via 取最新", () => {
    const merged = mergeWikiUpdateDetail(
      { via: "manual", changedSections: ["结论"], addedSourceIds: ["doc_a"], renamed: true },
      { via: "proposal", changedSections: ["依据", "结论"], removedSourceIds: ["doc_b"] },
    );
    expect(merged.via).toBe("proposal");
    expect(merged.changedSections).toEqual(["结论", "依据"]);
    expect(merged.addedSourceIds).toEqual(["doc_a"]);
    expect(merged.removedSourceIds).toEqual(["doc_b"]);
    expect(merged.renamed).toBe(true);
  });

  it("合并后空列表字段被清掉", () => {
    const merged = mergeWikiUpdateDetail(
      { changedSections: ["结论"] },
      { changedSections: undefined, renamed: false },
    );
    expect(merged.changedSections).toEqual(["结论"]);
  });
});

describe("计数与「自你上次来」分组", () => {
  function entry(overrides: Partial<WikiUpdateEntry>): WikiUpdateEntry {
    return {
      id: "u:1",
      level: "topic",
      kind: "topic_compiled",
      kindLabel: "编译更新",
      documentId: "doc_t",
      title: "主题",
      topicId: null,
      topicTitle: null,
      sectionId: null,
      sectionTitle: null,
      categoryKey: null,
      categoryName: null,
      detail: {},
      summary: "内容已更新",
      actorId: null,
      createdAt: 1000,
      available: true,
      sourceStale: false,
      ...overrides,
    };
  }

  it("计数按层级汇总并记录最新时间", () => {
    const counts = summarizeUpdateCounts([
      { level: "index", createdAt: 3000 },
      { level: "topic", createdAt: 2000 },
      { level: "topic", createdAt: 1500 },
      { level: "doc", createdAt: 1000 },
    ]);
    expect(counts).toMatchObject({ index: 1, topic: 2, doc: 1, total: 4, latestAt: 3000, truncated: false });
    expect(describeWikiUpdateCounts(counts)).toBe("1 项索引变动、2 个主题页更新、1 篇文档更新");
  });

  it("截断时摘要带「至少」且全 0 返回空串", () => {
    const counts = summarizeUpdateCounts([{ level: "topic", createdAt: 10 }], true);
    expect(describeWikiUpdateCounts(counts)).toBe("至少 1 个主题页更新");
    expect(describeWikiUpdateCounts(emptyWikiUpdateCounts())).toBe("");
  });

  it("分组：按层级拆分、时间倒序、超出上限截断", () => {
    const groups = groupSinceLastVisit(
      [
        entry({ id: "a", level: "doc", kind: "doc_added", createdAt: 100 }),
        entry({ id: "b", level: "index", kind: "index_created", createdAt: 400 }),
        entry({ id: "c", level: "topic", kind: "topic_compiled", createdAt: 300 }),
        entry({ id: "d", level: "topic", kind: "topic_edited", createdAt: 200 }),
        entry({ id: "e", level: "doc", kind: "doc_edited", createdAt: 250 }),
      ],
      { index: 12, topics: 1, docs: 30 },
    );
    expect(groups.total).toBe(5);
    expect(groups.index.map((e) => e.id)).toEqual(["b"]);
    expect(groups.topics.map((e) => e.id)).toEqual(["c"]);
    expect(groups.docs.map((e) => e.id)).toEqual(["e", "a"]);
    expect(groups.latestAt).toBe(400);
    expect(groups.truncated).toBe(true);
    expect(groups.counts).toMatchObject({
      index: 1,
      topic: 2,
      doc: 2,
      total: 5,
      truncated: false,
      latestAt: 400,
    });
  });

  it("counts 不受分组上限裁剪：数组封顶后计数仍是真实命中数", () => {
    const groups = groupSinceLastVisit(
      [
        entry({ id: "i1", level: "index", kind: "index_created", createdAt: 100 }),
        entry({ id: "i2", level: "index", kind: "index_created", createdAt: 90 }),
        entry({ id: "t1", createdAt: 80 }),
        entry({ id: "t2", createdAt: 70 }),
        entry({ id: "d1", level: "doc", kind: "doc_added", createdAt: 60 }),
      ],
      { index: 1, topics: 1, docs: 1 },
    );
    expect(groups.index).toHaveLength(1);
    expect(groups.topics).toHaveLength(1);
    expect(groups.docs).toHaveLength(1);
    expect(groups.total).toBe(5);
    expect(groups.truncated).toBe(true);
    expect(groups.counts).toMatchObject({ index: 2, topic: 2, doc: 1, total: 5, truncated: false });
    expect(describeWikiUpdateCounts(groups.counts)).toBe(
      "2 项索引变动、2 个主题页更新、1 篇文档更新",
    );
  });

  it("空列表：total 0、latestAt null、未截断", () => {
    const groups = groupSinceLastVisit([]);
    expect(groups).toMatchObject({ total: 0, latestAt: null, truncated: false });
    expect(groups.index).toEqual([]);
    expect(groups.topics).toEqual([]);
    expect(groups.docs).toEqual([]);
    expect(groups.counts).toEqual(emptyWikiUpdateCounts());
  });
});

describe("更新流展示投影（updates-view）", () => {
  function makeEntry(overrides: Partial<WikiUpdateEntry> & { id: string }): WikiUpdateEntry {
    return {
      level: "topic",
      kind: "topic_compiled",
      kindLabel: "编译更新",
      documentId: `doc_${overrides.id}`,
      title: `条目 ${overrides.id}`,
      topicId: null,
      topicTitle: null,
      sectionId: null,
      sectionTitle: null,
      categoryKey: "folder:p",
      categoryName: "产品",
      detail: {},
      summary: "结论 有改动",
      actorId: null,
      createdAt: 1000,
      available: true,
      sourceStale: false,
      ...overrides,
    };
  }

  it("按三层切片：各自限量、total 为命中总数、超限标 truncated", () => {
    const entries = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeEntry({ id: `i${i}`, level: "index", kind: "index_edited", createdAt: 500 - i }),
      ),
      ...Array.from({ length: 9 }, (_, i) =>
        makeEntry({ id: `t${i}`, createdAt: 400 - i }),
      ),
      makeEntry({ id: "d1", level: "doc", kind: "doc_edited", createdAt: 100 }),
      makeEntry({ id: "d2", level: "doc", kind: "doc_added", createdAt: 90 }),
    ];
    const view = buildWikiSectionUpdates(entries);
    expect(WIKI_SECTION_UPDATE_LIMITS).toEqual({ index: 3, topics: 8, docs: 8 });
    expect(view.index.entries).toHaveLength(3);
    expect(view.index.total).toBe(5);
    expect(view.index.truncated).toBe(true);
    expect(view.topics.entries).toHaveLength(8);
    expect(view.topics.total).toBe(9);
    expect(view.topics.truncated).toBe(true);
    expect(view.docs.entries.map((e) => e.id)).toEqual(["d1", "d2"]);
    expect(view.docs.total).toBe(2);
    expect(view.docs.truncated).toBe(false);
    expect(view.scanTruncated).toBe(false);
  });

  it("自定义限量与扫描截断：scanTruncated 让所有切片都标截断", () => {
    const view = buildWikiSectionUpdates([makeEntry({ id: "t1" })], {
      limits: { topics: 0 },
      scanTruncated: true,
    });
    expect(view.topics.entries).toEqual([]);
    expect(view.topics.total).toBe(1);
    expect(view.topics.truncated).toBe(true);
    expect(view.index.truncated).toBe(true);
    expect(view.docs.truncated).toBe(true);
    expect(view.scanTruncated).toBe(true);
  });

  it("更新页合并：全部层级按时间倒序（同时间按 id）、按 limit 截断并给出 matched", () => {
    const view = buildWikiSectionUpdates(
      [
        makeEntry({ id: "a", level: "index", kind: "index_created", createdAt: 300 }),
        makeEntry({ id: "b", createdAt: 200 }),
        makeEntry({ id: "c", createdAt: 200 }),
        makeEntry({ id: "d", level: "doc", kind: "doc_added", createdAt: 100 }),
      ],
      { limits: { index: 10, topics: 10, docs: 10 } },
    );
    const all = selectUpdateFeed(view, { limit: 3 });
    expect(all.entries.map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(all.matched).toBe(4);
    expect(all.truncated).toBe(true);

    const onlyDocs = selectUpdateFeed(view, { level: "doc", limit: 3 });
    expect(onlyDocs.entries.map((e) => e.id)).toEqual(["d"]);
    expect(onlyDocs.matched).toBe(1);
    expect(onlyDocs.truncated).toBe(false);

    expect(selectUpdateFeed(view, { level: "topic", limit: 1 })).toMatchObject({
      matched: 2,
      truncated: true,
    });
    expect(
      selectUpdateFeed(view, { level: "topic", limit: 1 }).entries.map((e) => e.id),
    ).toEqual(["b"]);
  });

  it("空视图：全部层级 merged 为空且未截断", () => {
    const view = buildWikiSectionUpdates([]);
    expect(selectUpdateFeed(view, { limit: 100 })).toEqual({
      entries: [],
      matched: 0,
      truncated: false,
    });
  });

  it("条目映射到列表行模型：状态按当前主题查、缺分类回落空串", () => {
    const statuses = topicStatusMapOf([
      { id: "doc_t1", status: "stale" },
      { id: "doc_t2", status: "ok" },
    ]);
    expect(statuses.get("doc_t1")).toBe("stale");
    const item = toRecentUpdateItem(
      makeEntry({ id: "t1", documentId: "doc_t1", createdAt: 1234 }),
      statuses,
    );
    expect(item).toEqual({
      id: "t1",
      documentId: "doc_t1",
      title: "条目 t1",
      categoryKey: "folder:p",
      categoryName: "产品",
      status: "stale",
      updatedAt: 1234,
      kindLabel: "编译更新",
      summary: "结论 有改动",
      available: true,
    });
    const untyped = toRecentUpdateItem(
      makeEntry({
        id: "x",
        documentId: "gone",
        categoryKey: null,
        categoryName: null,
        available: false,
      }),
    );
    expect(untyped.categoryKey).toBe("");
    expect(untyped.categoryName).toBe("");
    expect(untyped.status).toBeUndefined();
    expect(untyped.available).toBe(false);
  });

  it("「自你上次来」摘要 → 新条目标记集合：取三层条目 id，空摘要为空集", () => {
    const summary = groupSinceLastVisit([
      makeEntry({ id: "i1", level: "index", kind: "index_created", createdAt: 300 }),
      makeEntry({ id: "t1", createdAt: 200 }),
      makeEntry({ id: "d1", level: "doc", kind: "doc_added", createdAt: 100 }),
    ]);
    const ids = newUpdateIdsOf(summary);
    expect([...ids].sort()).toEqual(["d1", "i1", "t1"]);
    expect(newUpdateIdsOf(null).size).toBe(0);
  });
});

describe("更新时间筛选（?day=YYYY-MM-DD）", () => {
  it("dayKeyOf 用本地日期（含跨天边界）", () => {
    expect(dayKeyOf(new Date(2026, 11, 26, 0, 0, 0).getTime())).toBe("2026-12-26");
    expect(dayKeyOf(new Date(2026, 11, 26, 23, 59, 59).getTime())).toBe("2026-12-26");
    expect(dayKeyOf(new Date(2026, 11, 27, 0, 0, 0).getTime())).toBe("2026-12-27");
  });

  it("parseDayKey 给出左闭右开的当日区间", () => {
    const range = parseDayKey("2026-12-26");
    expect(range?.key).toBe("2026-12-26");
    expect(range?.start).toBe(new Date(2026, 11, 26, 0, 0, 0).getTime());
    expect(range?.end).toBe(new Date(2026, 11, 27, 0, 0, 0).getTime());
  });

  it("非法格式 / 假日期 / 非字符串一律返回 null（回落全部时间）", () => {
    for (const value of ["", "2026-12", "2026/12/26", "2026-02-30", "abc", undefined, 42]) {
      expect(parseDayKey(value)).toBeNull();
    }
  });

  it("isInDayRange 左闭右开：当日零点计入、次日零点不计入", () => {
    const range = parseDayKey("2026-12-26");
    expect(isInDayRange(new Date(2026, 11, 26, 0, 0, 0).getTime(), range)).toBe(true);
    expect(isInDayRange(new Date(2026, 11, 26, 23, 59, 59, 999).getTime(), range)).toBe(true);
    expect(isInDayRange(new Date(2026, 11, 27, 0, 0, 0).getTime(), range)).toBe(false);
    expect(isInDayRange(new Date(2026, 11, 25, 23, 59, 59).getTime(), range)).toBe(false);
    expect(isInDayRange(123, null)).toBe(true);
  });
});
