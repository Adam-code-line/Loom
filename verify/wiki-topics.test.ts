/**
 * 主题派生层回归（docs/04-知识区与Wiki/主题视图与分层知识图谱方案.md §4.10）。
 *
 *   npx vitest run verify/wiki-topics.test.ts
 *
 * 这里锁的是 Wiki 首页与图谱共用的口径：来源计数、状态、分类、重要主题、
 * 待编译与未归档。任何一条变了，页面上的数字就说不清来自哪篇文档。
 */
import { describe, expect, it } from "vitest";

import {
  SOURCELESS_KEY,
  SOURCELESS_NAME,
  UNCATEGORIZED_KEY,
  buildTopicIndex,
  computePendingMerge,
  documentCategoryKey,
  topicLead,
  type TopicDocInput,
  type TopicIndexInput,
  type TopicPageInput,
} from "../src/lib/wiki/topics";

const doc = (partial: Partial<TopicDocInput> & { id: string }): TopicDocInput => ({
  title: `文档${partial.id}`,
  summary: "",
  docKind: "note",
  inbox: false,
  folderId: null,
  pinned: false,
  tags: [],
  sourceDocIds: [],
  updatedAt: 0,
  ...partial,
});

const topic = (partial: Partial<TopicPageInput> & { id: string }): TopicPageInput => ({
  ...doc(partial),
  docKind: "synthesis",
  ...partial,
});

function build(overrides: Partial<TopicIndexInput>): ReturnType<typeof buildTopicIndex> {
  return buildTopicIndex({
    docs: [],
    syntheses: [],
    indexes: [],
    folders: [],
    existingDocIds: new Set(),
    ...overrides,
  });
}

describe("来源计数与状态", () => {
  it("孤立引用不计入来源数，且标记「引用失效」", () => {
    const index = build({
      docs: [doc({ id: "a", updatedAt: 10 })],
      syntheses: [topic({ id: "s", sourceDocIds: ["a", "gone", "s"], updatedAt: 50 })],
      existingDocIds: new Set(["a", "s"]),
    });
    const card = index.topics[0];
    expect(card.sourceDocIds).toEqual(["a"]);
    expect(card.sourceCount).toBe(1);
    expect(card.status).toBe("broken");
  });

  it("单篇文档空间分类：根目录优先 → 标签 → 未分类", () => {
    const folders = [
      { id: "root", name: "工程", parentId: null },
      { id: "child", name: "前端", parentId: "root" },
    ];
    expect(documentCategoryKey({ folderId: "child", tags: "[]" }, folders)).toBe("folder:root");
    expect(documentCategoryKey({ folderId: null, tags: '["React","前端"]' }, folders)).toBe(
      "tag:react",
    );
    expect(documentCategoryKey({ folderId: null, tags: "[]" }, folders)).toBe(UNCATEGORIZED_KEY);
  });

  it("共享来源传入 externalSources 后计入来源数，且不误判 broken", () => {
    const index = build({
      docs: [doc({ id: "a" })],
      externalSources: [doc({ id: "shared" })],
      syntheses: [topic({ id: "s", sourceDocIds: ["a", "shared"] })],
      existingDocIds: new Set(["a", "s"]),
    });
    const card = index.topics[0];
    expect(card.sourceDocIds).toEqual(["a", "shared"]);
    expect(card.sourceCount).toBe(2);
    expect(card.status).not.toBe("broken");
  });

  it("有效来源 ≤ 1 篇标记「来源不足」（empty = 单薄，不是空白页面；M12 锁语义）", () => {
    const index = build({
      docs: [doc({ id: "a" })],
      syntheses: [topic({ id: "s", sourceDocIds: ["a"] })],
      existingDocIds: new Set(["a", "s"]),
    });
    const zeroSource = build({
      syntheses: [topic({ id: "s0" })],
      existingDocIds: new Set(["s0"]),
    });
    expect(index.topics[0].status).toBe("empty");
    expect(zeroSource.topics[0].status).toBe("empty");
  });

  it("标题或摘要写了「部分完成」优先于过期判定", () => {
    const index = build({
      docs: [doc({ id: "a", updatedAt: 100 }), doc({ id: "b" })],
      syntheses: [
        topic({ id: "s", title: "主题（部分完成）", sourceDocIds: ["a", "b"], updatedAt: 50 }),
      ],
      existingDocIds: new Set(["a", "b", "s"]),
    });
    expect(index.topics[0].status).toBe("partial");
  });

  it("来源晚于主题页更新时间标记「可能过期」", () => {
    const index = build({
      docs: [doc({ id: "a", updatedAt: 100 }), doc({ id: "b", updatedAt: 10 })],
      syntheses: [topic({ id: "s", sourceDocIds: ["a", "b"], updatedAt: 50 })],
      existingDocIds: new Set(["a", "b", "s"]),
    });
    expect(index.topics[0].status).toBe("stale");
  });

  it("来源齐全且都早于主题页时状态为正常", () => {
    const index = build({
      docs: [doc({ id: "a", updatedAt: 10 }), doc({ id: "b", updatedAt: 20 })],
      syntheses: [topic({ id: "s", sourceDocIds: ["a", "b"], updatedAt: 50 })],
      existingDocIds: new Set(["a", "b", "s"]),
    });
    expect(index.topics[0].status).toBe("ok");
  });
});

describe("导语回退", () => {
  it("摘要优先", () => {
    expect(topicLead(topic({ id: "s", summary: "一句话结论" }))).toBe("一句话结论");
  });

  it("没有摘要时取正文第一个非标题段落", () => {
    const lead = topicLead(
      topic({ id: "s", content: "# 标题\n\n第一段结论。\n\n第二段。" }),
    );
    expect(lead).toBe("第一段结论。");
  });

  it("摘要与正文都没有时给占位", () => {
    expect(topicLead(topic({ id: "s" }))).toBe("待补充导语");
  });
});

describe("分类派生", () => {
  const folders = [
    { id: "root", name: "产品", parentId: null },
    { id: "child", name: "定价", parentId: "root" },
  ];

  it("目录优先，取第一层目录名", () => {
    const index = build({
      folders,
      docs: [doc({ id: "a", tags: ["技术"] })],
      syntheses: [topic({ id: "s", folderId: "child", sourceDocIds: ["a"] })],
      existingDocIds: new Set(["a", "s"]),
    });
    expect(index.topics[0].categoryKey).toBe("folder:root");
    expect(index.topics[0].categoryName).toBe("产品");
  });

  it("没有目录时从来源文档的标签里取最高频", () => {
    const index = build({
      docs: [
        doc({ id: "a", tags: ["产品"] }),
        doc({ id: "b", tags: ["产品"] }),
        doc({ id: "c", tags: ["技术"] }),
      ],
      syntheses: [topic({ id: "s", sourceDocIds: ["a", "b", "c"] })],
      existingDocIds: new Set(["a", "b", "c", "s"]),
    });
    expect(index.topics[0].categoryKey).toBe("tag:产品");
  });

  it("一个来源都没有的主题归入「无来源」独立桶（M13）", () => {
    const index = build({
      syntheses: [topic({ id: "s" })],
      existingDocIds: new Set(["s"]),
    });
    expect(index.topics[0].categoryKey).toBe(SOURCELESS_KEY);
    expect(index.topics[0].categoryName).toBe(SOURCELESS_NAME);
  });

  it("有来源但派生不出分类时归入未分类", () => {
    const index = build({
      docs: [doc({ id: "a" })],
      syntheses: [topic({ id: "s", sourceDocIds: ["a"] })],
      existingDocIds: new Set(["a", "s"]),
    });
    expect(index.topics[0].categoryKey).toBe(UNCATEGORIZED_KEY);
    expect(index.topics[0].categoryName).toBe("未分类");
  });

  it("分类导航带主题数，无来源与未分类各成一桶", () => {
    const index = build({
      folders,
      docs: [doc({ id: "a" }), doc({ id: "b" })],
      syntheses: [
        topic({ id: "s1", folderId: "child", sourceDocIds: ["a"] }),
        topic({ id: "s2", sourceDocIds: ["b"], tags: [] }),
        topic({ id: "s3", tags: [] }),
      ],
      existingDocIds: new Set(["a", "b", "s1", "s2", "s3"]),
    });
    const keys = index.categories.map((category) => category.key);
    expect(keys).toContain("folder:root");
    expect(keys).toContain(UNCATEGORIZED_KEY);
    expect(keys).toContain(SOURCELESS_KEY);
    expect(index.categories.reduce((sum, category) => sum + category.docCount, 0)).toBe(3);
  });
});

describe("重要主题", () => {
  it("置顶优先，其次来源数，最多 6 个", () => {
    const docs = Array.from({ length: 8 }, (_, i) => doc({ id: `d${i}` }));
    const syntheses = Array.from({ length: 8 }, (_, i) =>
      topic({
        id: `s${i}`,
        pinned: i === 7,
        sourceDocIds: i === 0 ? [] : [`d${i}`],
        updatedAt: i,
      }),
    );
    const index = build({
      docs,
      syntheses,
      existingDocIds: new Set([...docs.map((d) => d.id), ...syntheses.map((s) => s.id)]),
    });
    expect(index.importantTopicIds).toHaveLength(6);
    expect(index.importantTopicIds[0]).toBe("s7");
  });
});

describe("待编译、未归档与统计", () => {
  it("同标签 ≥3 篇且没有主题页覆盖时进入待编译", () => {
    const docs = ["a", "b", "c"].map((id) => doc({ id, tags: ["设计"] }));
    const index = build({
      docs,
      existingDocIds: new Set(docs.map((d) => d.id)),
    });
    expect(index.pending.map((item) => item.tag)).toEqual(["设计"]);
    expect(index.pending[0].docCount).toBe(3);
    expect(index.stats.pendingCount).toBe(1);
  });

  it("已有主题页带同一标签时不再提示待编译", () => {
    const docs = ["a", "b", "c"].map((id) => doc({ id, tags: ["设计"] }));
    const index = build({
      docs,
      syntheses: [topic({ id: "s", tags: ["设计", "主题页"], sourceDocIds: ["a", "b", "c"] })],
      existingDocIds: new Set([...docs.map((d) => d.id), "s"]),
    });
    expect(index.pending).toHaveLength(0);
  });

  it("主题页标签不同但已声明簇内文档为来源时，同样不算待编译（体检实例，2026-12-25）", () => {
    const docs = [
      doc({ id: "r1", tags: '["体检"]' }),
      doc({ id: "r2", tags: '["体检"]' }),
      doc({ id: "r3", tags: '["体检"]' }),
    ];
    const index = build({
      docs,
      syntheses: [
        topic({
          id: "s",
          title: "体检报告",
          tags: '["体检报告"]',
          sourceDocIds: ["r1", "r2", "r3"],
        }),
      ],
      existingDocIds: new Set(["r1", "r2", "r3", "s"]),
    });
    // 来源已被声明 → 只能并入，不再提示「待生成」；否则点一次就重复编译一次。
    expect(index.pending).toHaveLength(0);
    expect(index.stats.pendingCount).toBe(0);
  });

  it("只有草稿主题时不算覆盖：不进待编译，改标「已有草稿待转正」（D9 / M7）", () => {
    const docs = ["a", "b", "c"].map((id) => doc({ id, tags: ["设计"] }));
    const index = build({
      docs,
      syntheses: [topic({ id: "draft", inbox: true, tags: ["设计"], sourceDocIds: ["a"] })],
      existingDocIds: new Set([...docs.map((d) => d.id), "draft"]),
    });
    expect(index.pending).toHaveLength(0);
    expect(index.draftCoveredTags).toEqual(["设计"]);
  });

  it("正式主题覆盖后，同标签不再出现在「已有草稿待转正」", () => {
    const docs = ["a", "b", "c"].map((id) => doc({ id, tags: ["设计"] }));
    const index = build({
      docs,
      syntheses: [
        topic({ id: "s", tags: ["设计"], sourceDocIds: ["a", "b", "c"] }),
        topic({ id: "draft", inbox: true, tags: ["设计", "前端"], sourceDocIds: ["a"] }),
      ],
      existingDocIds: new Set([...docs.map((d) => d.id), "s", "draft"]),
    });
    expect(index.pending).toHaveLength(0);
    expect(index.draftCoveredTags).toEqual(["前端"]);
  });

  it("未归档排除强归属、弱归属与主题页本身", () => {
    const docs = [
      doc({ id: "a", tags: ["产品"] }),
      doc({ id: "b", tags: ["产品"] }),
      doc({ id: "c", tags: ["杂项"] }),
    ];
    const index = build({
      docs,
      syntheses: [topic({ id: "s", tags: ["产品"], sourceDocIds: ["a"] })],
      existingDocIds: new Set(["a", "b", "c", "s"]),
    });
    // a 强归属；b 与主题标签「产品」弱归属（待并入）；c 未归档。主题页不在 docs 里。
    expect(index.unfiled.map((item) => item.id)).toEqual(["c"]);
    expect(index.unfiled.map((item) => item.id)).not.toContain("s");
    // 覆盖只算强归属：标签命中不再冒充"已编译覆盖"。
    expect(index.stats.coveredDocs).toBe(1);
    expect(index.stats.pendingMergeDocs).toBe(1);
    expect(index.stats.totalDocs).toBe(3);
    expect(index.stats.unfiledCount).toBe(1);
  });
});

describe("待并入（强 / 弱归属拆分）", () => {
  it("标签命中但未声明为来源 → 计入待并入，不计入来源数", () => {
    const docs = [doc({ id: "a" }), doc({ id: "b", tags: ["前端"] })];
    const index = build({
      docs,
      syntheses: [topic({ id: "s", tags: ["前端"], sourceDocIds: ["a"], updatedAt: 50 })],
      existingDocIds: new Set(["a", "b", "s"]),
    });
    const card = index.topics[0];
    expect(card.sourceCount).toBe(1);
    expect(card.sourceDocIds).toEqual(["a"]);
    expect(card.pendingMergeCount).toBe(1);
    expect(card.pendingMergeDocs).toEqual([{ id: "b", title: "文档b" }]);
    expect(index.stats.coveredDocs).toBe(1);
    expect(index.stats.pendingMergeDocs).toBe(1);
  });

  it("一篇文档命中多个主题时只计入交集最多的主主题", () => {
    const docs = [doc({ id: "x", tags: ["前端", "浏览器", "安全"] })];
    const index = build({
      docs,
      syntheses: [
        topic({ id: "s1", tags: ["前端"], sourceDocIds: ["a"], updatedAt: 10 }),
        topic({ id: "s2", tags: ["前端", "浏览器"], sourceDocIds: ["b"], updatedAt: 5 }),
      ],
      existingDocIds: new Set(["a", "b", "x", "s1", "s2"]),
    });
    const s1 = index.topics.find((item) => item.id === "s1");
    const s2 = index.topics.find((item) => item.id === "s2");
    expect(s2?.pendingMergeDocs.map((item) => item.id)).toEqual(["x"]);
    expect(s1?.pendingMergeCount).toBe(0);
    // 主主题去重后，总数仍是一篇文档。
    expect(index.stats.pendingMergeDocs).toBe(1);
  });

  it("已被任一主题页声明的文档不进「待并入」", () => {
    const docs = [doc({ id: "a", tags: ["前端", "产品"] })];
    const index = build({
      docs,
      syntheses: [
        topic({ id: "s1", tags: ["前端"], sourceDocIds: ["a"] }),
        topic({ id: "s2", tags: ["产品"], sourceDocIds: ["b"] }),
      ],
      existingDocIds: new Set(["a", "b", "s1", "s2"]),
    });
    expect(index.topics.every((card) => card.pendingMergeCount === 0)).toBe(true);
    expect(index.stats.pendingMergeDocs).toBe(0);
  });

  it("草稿主题不产生待并入（还没转正就不是已覆盖结论）", () => {
    const docs = [doc({ id: "a", tags: ["前端"] })];
    const index = build({
      docs,
      syntheses: [topic({ id: "draft", inbox: true, tags: ["前端"] })],
      existingDocIds: new Set(["a", "draft"]),
    });
    expect(index.stats.pendingMergeDocs).toBe(0);
    expect(index.draftTopics[0].pendingMergeCount).toBe(0);
  });

  it("自动化档位关闭（showPendingMerge=false）时不派生待并入，标签文档回到未归档", () => {
    const docs = [doc({ id: "a" }), doc({ id: "b", tags: ["前端"] })];
    const index = build({
      docs,
      syntheses: [topic({ id: "s", tags: ["前端"], sourceDocIds: ["a"] })],
      existingDocIds: new Set(["a", "b", "s"]),
      showPendingMerge: false,
    });
    expect(index.stats.pendingMergeDocs).toBe(0);
    expect(index.topics[0].pendingMergeCount).toBe(0);
    expect(index.unfiled.map((item) => item.id)).toEqual(["b"]);
  });
});

describe("相关主题与草稿", () => {
  it("共享来源比例 ≥ 0.2 时互相成为相关主题", () => {
    const docs = ["a", "b"].map((id) => doc({ id }));
    const index = build({
      docs,
      syntheses: [
        topic({ id: "s1", sourceDocIds: ["a", "b"] }),
        topic({ id: "s2", sourceDocIds: ["a"] }),
      ],
      existingDocIds: new Set(["a", "b", "s1", "s2"]),
    });
    const card = index.topics.find((item) => item.id === "s1");
    expect(card?.relatedTopicIds).toContain("s2");
  });

  it("主题页之间的双链也算相关主题", () => {
    const index = build({
      syntheses: [topic({ id: "s1" }), topic({ id: "s2" })],
      existingDocIds: new Set(["s1", "s2"]),
      explicitLinks: [{ sourceId: "s1", targetId: "s2" }],
    });
    expect(index.topics.find((item) => item.id === "s1")?.relatedTopicIds).toContain("s2");
  });

  it("synthesis 草稿不进主题卡，只进待确认", () => {
    const index = build({
      syntheses: [topic({ id: "draft", inbox: true }), topic({ id: "live" })],
      existingDocIds: new Set(["draft", "live"]),
    });
    expect(index.topics.map((item) => item.id)).toEqual(["live"]);
    expect(index.draftTopics.map((item) => item.id)).toEqual(["draft"]);
    expect(index.stats.topicCount).toBe(1);
    expect(index.stats.draftCount).toBe(1);
  });
});

describe("computePendingMerge（首页与主题页共用的待并入分配）", () => {
  const topicRef = (
    id: string,
    tags: string[],
    extra: { pinned?: boolean; updatedAt?: number } = {},
  ) => ({
    id,
    tags,
    pinned: extra.pinned ?? false,
    updatedAt: extra.updatedAt ?? 0,
  });

  it("标签相交的文档被指派到对应主题", () => {
    const docs = [doc({ id: "a", tags: ["前端"] })];
    const { byTopic, weakCovered } = computePendingMerge({
      docs,
      topics: [topicRef("s", ["前端"])],
      strongCovered: new Set(),
      enabled: true,
    });
    expect(byTopic.get("s")).toEqual([{ id: "a", title: "文档a" }]);
    expect(weakCovered).toEqual(new Set(["a"]));
  });

  it("一篇文档命中多个主题时只计入交集最多的主主题", () => {
    const docs = [doc({ id: "x", tags: ["前端", "浏览器", "安全"] })];
    const { byTopic } = computePendingMerge({
      docs,
      topics: [
        topicRef("s1", ["前端"], { updatedAt: 10 }),
        topicRef("s2", ["前端", "浏览器"], { updatedAt: 5 }),
      ],
      strongCovered: new Set(),
      enabled: true,
    });
    expect(byTopic.get("s2")?.map((d) => d.id)).toEqual(["x"]);
    expect(byTopic.get("s1")).toBeUndefined();
  });

  it("并列交集时按 置顶 → 更新时间 → id 选主主题", () => {
    const docs = [doc({ id: "x", tags: ["前端"] })];
    const { byTopic } = computePendingMerge({
      docs,
      topics: [
        topicRef("a", ["前端"], { updatedAt: 5 }),
        topicRef("b", ["前端"], { pinned: true, updatedAt: 1 }),
      ],
      strongCovered: new Set(),
      enabled: true,
    });
    // b 置顶优先，尽管更新时间更早。
    expect(byTopic.get("b")?.map((d) => d.id)).toEqual(["x"]);
    expect(byTopic.get("a")).toBeUndefined();
  });

  it("已被声明为来源（strongCovered）的文档不进待并入", () => {
    const docs = [doc({ id: "a", tags: ["前端"] })];
    const { byTopic, weakCovered } = computePendingMerge({
      docs,
      topics: [topicRef("s", ["前端"])],
      strongCovered: new Set(["a"]),
      enabled: true,
    });
    expect(byTopic.size).toBe(0);
    expect(weakCovered.size).toBe(0);
  });

  it("enabled=false 时不派生任何待并入", () => {
    const docs = [doc({ id: "a", tags: ["前端"] })];
    const { byTopic, weakCovered } = computePendingMerge({
      docs,
      topics: [topicRef("s", ["前端"])],
      strongCovered: new Set(),
      enabled: false,
    });
    expect(byTopic.size).toBe(0);
    expect(weakCovered.size).toBe(0);
  });

  it("保持 docs 输入顺序，无标签文档被忽略", () => {
    const docs = [
      doc({ id: "first", tags: ["前端"] }),
      doc({ id: "notag" }),
      doc({ id: "second", tags: ["前端"] }),
    ];
    const { byTopic } = computePendingMerge({
      docs,
      topics: [topicRef("s", ["前端"])],
      strongCovered: new Set(),
      enabled: true,
    });
    expect(byTopic.get("s")?.map((d) => d.id)).toEqual(["first", "second"]);
  });
});
