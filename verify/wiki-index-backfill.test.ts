/**
 * Wiki 索引树首次回填与影子校验回归
 * （docs/04-知识区与Wiki/Wiki统一索引树方案.md §十、§十二）。
 *
 *   npx vitest run verify/wiki-index-backfill.test.ts
 *
 * 锁的是回填的幂等与克制：Folder 才建索引、标签只复用、同名冲突不猜、
 * 已有导航位置不覆盖、重复计划零差异；影子校验必须能发现主题 / 来源 / 路径丢失。
 */
import { describe, expect, it } from "vitest";

import {
  buildWikiIndexTree,
  type WikiNodeDocument,
  type WikiNavigationRow,
} from "../src/lib/wiki/index-tree";
import {
  buildWikiBackfillPlan,
  compareWikiIndexTreeShadow,
  type BackfillNodeRow,
  type BuildWikiBackfillPlanInput,
} from "../src/lib/wiki/index-tree-backfill";
import {
  SOURCELESS_KEY,
  UNCATEGORIZED_KEY,
  type TopicCard,
  type TopicCategory,
} from "../src/lib/wiki/topics";

const topicCard = (
  id: string,
  categoryKey: string,
  categoryName: string,
  overrides: Partial<TopicCard> = {},
): TopicCard => ({
  id,
  title: id,
  lead: "",
  status: "ok",
  sourceDocIds: [],
  sourceCount: 0,
  pendingMergeDocs: [],
  pendingMergeCount: 0,
  categoryKey,
  categoryName,
  pinned: false,
  relatedTopicIds: [],
  updatedAt: 0,
  tags: [],
  imageCount: 0,
  imageCover: null,
  ...overrides,
});

const category = (
  key: string,
  name: string,
  topicIds: string[],
): TopicCategory => ({ key, name, topicIds, docCount: topicIds.length });

const row = (
  documentId: string,
  parentId: string | null,
  position = 0,
  originKey: string | null = null,
): BackfillNodeRow => ({ documentId, parentId, position, originKey });

const indexDoc = (id: string, title: string) => ({ id, title });

function build(overrides: Partial<BuildWikiBackfillPlanInput>) {
  return buildWikiBackfillPlan({
    ownerId: "u1",
    topics: [],
    categories: [],
    indexes: [],
    rows: [],
    ...overrides,
  });
}

describe("Folder 分类", () => {
  it("复用唯一同名索引，主题按置顶 → 标题 → id 排序", () => {
    const plan = build({
      topics: [
        topicCard("t1", "folder:f1", "技术", { title: "乙", updatedAt: 1 }),
        topicCard("t2", "folder:f1", "技术", { title: "甲", pinned: true }),
      ],
      categories: [category("folder:f1", "技术", ["t1", "t2"])],
      indexes: [indexDoc("idx-tech", "技术")],
    });

    expect(plan.containers).toEqual([
      {
        key: "folder:f1",
        title: "技术",
        originKey: "folder:f1",
        documentId: "idx-tech",
        parentId: null,
        position: 0,
        hasNode: false,
      },
    ]);
    expect(plan.placements).toEqual([
      {
        documentId: "idx-tech",
        kind: "index",
        containerKey: null,
        position: 0,
        originKey: "folder:f1",
      },
      {
        documentId: "t2",
        kind: "topic",
        containerKey: "folder:f1",
        position: 0,
      },
      {
        documentId: "t1",
        kind: "topic",
        containerKey: "folder:f1",
        position: 1,
      },
    ]);
    expect(plan.originKeyUpdates).toEqual([
      { documentId: "idx-tech", originKey: "folder:f1" },
    ]);
    expect(plan.stats).toMatchObject({
      topics: 2,
      placedTopics: 2,
      unplacedTopics: 0,
      indexesRegistered: 1,
      indexesToCreate: 0,
    });
  });

  it("没有同名索引时新建索引，originKey = 分类键", () => {
    const plan = build({
      topics: [topicCard("t1", "folder:f1", "工程")],
      categories: [category("folder:f1", "工程", ["t1"])],
    });

    expect(plan.containers).toEqual([
      {
        key: "folder:f1",
        title: "工程",
        originKey: "folder:f1",
        documentId: null,
        parentId: null,
        position: 0,
        hasNode: false,
      },
    ]);
    expect(plan.placements).toEqual([
      { documentId: "t1", kind: "topic", containerKey: "folder:f1", position: 0 },
    ]);
    expect(plan.stats).toMatchObject({
      indexesToCreate: 1,
      indexesRegistered: 1,
    });
  });

  it("同名 Folder 共享同一个新建索引，不重复建页", () => {
    const plan = build({
      topics: [
        topicCard("t1", "folder:a", "技术"),
        topicCard("t2", "folder:b", "技术"),
      ],
      categories: [
        category("folder:a", "技术", ["t1"]),
        category("folder:b", "技术", ["t2"]),
      ],
    });

    expect(plan.containers).toHaveLength(1);
    expect(plan.stats.indexesToCreate).toBe(1);
    expect(plan.placements.map((item) => item.containerKey)).toEqual([
      "folder:a",
      "folder:a",
    ]);
  });
});

describe("标签与未分类", () => {
  it("标签没有同名索引时保留未归入索引，不批量造页", () => {
    const plan = build({
      topics: [topicCard("t1", "tag:react", "react")],
      categories: [category("tag:react", "react", ["t1"])],
    });

    expect(plan.containers).toEqual([]);
    expect(plan.placements).toEqual([]);
    expect(plan.skipped).toEqual([
      {
        documentId: "t1",
        title: "t1",
        reason: "unplaced-tag",
        detail: "react",
      },
    ]);
    expect(plan.stats.unplacedTopics).toBe(1);
  });

  it("标签可以复用唯一同名索引", () => {
    const plan = build({
      topics: [topicCard("t1", "tag:react", "react")],
      categories: [category("tag:react", "react", ["t1"])],
      indexes: [indexDoc("idx-react", "react")],
    });

    expect(plan.containers[0]).toMatchObject({
      key: "tag:react",
      documentId: "idx-react",
    });
    expect(plan.placements).toEqual([
      {
        documentId: "idx-react",
        kind: "index",
        containerKey: null,
        position: 0,
        originKey: "tag:react",
      },
      { documentId: "t1", kind: "topic", containerKey: "tag:react", position: 0 },
    ]);
  });

  it("未分类主题保持未归入索引", () => {
    const plan = build({
      topics: [topicCard("t1", UNCATEGORIZED_KEY, "未分类")],
      categories: [category(UNCATEGORIZED_KEY, "未分类", ["t1"])],
    });

    expect(plan.containers).toEqual([]);
    expect(plan.placements).toEqual([]);
    expect(plan.skipped[0].reason).toBe("uncategorized");
  });

  it("无来源主题同样不建索引，跳过原因单独标注（M13）", () => {
    const plan = build({
      topics: [topicCard("t1", SOURCELESS_KEY, "无来源")],
      categories: [category(SOURCELESS_KEY, "无来源", ["t1"])],
    });

    expect(plan.containers).toEqual([]);
    expect(plan.placements).toEqual([]);
    expect(plan.skipped[0].reason).toBe("sourceless");
  });
});

describe("冲突与人工位置", () => {
  it("多个同名索引不猜、不合并", () => {
    const plan = build({
      topics: [topicCard("t1", "folder:f1", "技术")],
      categories: [category("folder:f1", "技术", ["t1"])],
      indexes: [indexDoc("idx-a", "技术"), indexDoc("idx-b", "技术")],
    });

    expect(plan.containers).toEqual([]);
    // 同名冲突只阻止主题归入，不阻止索引页本身登记为根节点。
    expect(plan.placements).toEqual([
      { documentId: "idx-a", kind: "index", containerKey: null, position: 0 },
      { documentId: "idx-b", kind: "index", containerKey: null, position: 1 },
    ]);
    expect(plan.skipped).toEqual([
      {
        documentId: "t1",
        title: "t1",
        reason: "duplicate-index-name",
        detail: "同名索引 2 个",
      },
    ]);
    expect(plan.stats.unplacedTopics).toBe(1);
  });

  it("已有导航位置的主题不被移动，新主题追加到同级末尾", () => {
    const plan = build({
      topics: [
        topicCard("t1", "folder:f1", "技术"),
        topicCard("t2", "folder:f1", "技术"),
      ],
      categories: [category("folder:f1", "技术", ["t1", "t2"])],
      indexes: [indexDoc("idx-tech", "技术")],
      rows: [row("idx-tech", null, 3, "folder:f1"), row("t1", "idx-tech", 2)],
    });

    expect(plan.containers[0]).toMatchObject({
      documentId: "idx-tech",
      parentId: null,
      position: 3,
      hasNode: true,
    });
    expect(plan.placements).toEqual([
      { documentId: "t2", kind: "topic", containerKey: "folder:f1", position: 3 },
    ]);
    expect(plan.skipped).toEqual([
      { documentId: "t1", title: "t1", reason: "already-placed" },
    ]);
    expect(plan.originKeyUpdates).toEqual([]);
    expect(plan.stats).toMatchObject({ placedTopics: 2, unplacedTopics: 0 });
  });

  it("全局《知识库索引》快照不登记为导航节点", () => {
    const plan = build({
      indexes: [indexDoc("snapshot", "知识库索引"), indexDoc("idx-tech", "技术")],
    });

    expect(plan.placements).toEqual([
      { documentId: "idx-tech", kind: "index", containerKey: null, position: 0 },
    ]);
    expect(plan.stats.indexesRegistered).toBe(1);
  });
});

describe("幂等", () => {
  it("重复执行计划为零差异", () => {
    const topics = [
      topicCard("t1", "folder:f1", "工程", { title: "乙" }),
      topicCard("t2", "folder:f1", "工程", { title: "甲", pinned: true }),
    ];
    const categories = [category("folder:f1", "工程", ["t1", "t2"])];
    const first = build({ topics, categories });
    const createdIndexId = "created:folder:f1";
    const created = first.containers.find((item) => !item.documentId);
    expect(created).toBeTruthy();

    const simulatedRows: BackfillNodeRow[] = [
      row(createdIndexId, null, created!.position, created!.originKey),
      ...first.placements
        .filter((item) => item.kind === "topic")
        .map((item) =>
          row(
            item.documentId,
            item.containerKey === created!.key ? createdIndexId : null,
            item.position,
          ),
        ),
    ];
    const second = build({
      topics,
      categories,
      indexes: [indexDoc(createdIndexId, created!.title)],
      rows: simulatedRows,
    });

    expect(second.stats.indexesToCreate).toBe(0);
    expect(second.placements).toEqual([]);
    expect(second.originKeyUpdates).toEqual([]);
    expect(second.skipped.every((item) => item.reason === "already-placed")).toBe(true);
    expect(second.stats.placedTopics).toBe(2);
  });
});

describe("影子校验", () => {
  const indexDocInput = (
    id: string,
    overrides: Partial<WikiNodeDocument> = {},
  ): WikiNodeDocument => ({
    id,
    title: id,
    docKind: "index",
    inbox: false,
    updatedAt: 0,
    sourceDocIds: [],
    ...overrides,
  });
  const topicDocInput = (
    id: string,
    sourceDocIds: string[],
  ): WikiNodeDocument => ({
    id,
    title: id,
    docKind: "synthesis",
    inbox: false,
    updatedAt: 0,
    sourceDocIds,
  });
  const navRow = (
    documentId: string,
    parentId: string | null,
  ): WikiNavigationRow => ({ documentId, parentId, position: 0 });

  const tree = buildWikiIndexTree({
    rows: [navRow("idx", null), navRow("t1", "idx")],
    documents: [indexDocInput("idx"), topicDocInput("t1", ["a"])],
    sourceDocs: [{ id: "a", title: "a", updatedAt: 0 }],
  });

  it("主题、来源与路径都在预期位置时通过", () => {
    const comparison = compareWikiIndexTreeShadow({
      topics: [topicCard("t1", "folder:f1", "技术", { sourceDocIds: ["a"] })],
      tree,
      expectedIndexByTopic: new Map([["t1", "idx"]]),
    });
    expect(comparison).toEqual({
      ok: true,
      missingTopics: [],
      extraTopics: [],
      misplacedTopics: [],
      missingSources: [],
    });
  });

  it("能发现主题丢失、路径不符与来源丢失", () => {
    const comparison = compareWikiIndexTreeShadow({
      topics: [
        topicCard("t1", "folder:f1", "技术", { sourceDocIds: ["a", "ghost"] }),
        topicCard("t2", "folder:f1", "技术"),
      ],
      tree,
      expectedIndexByTopic: new Map([["t1", "other-index"]]),
    });

    expect(comparison.ok).toBe(false);
    expect(comparison.missingTopics).toEqual(["t2"]);
    expect(comparison.misplacedTopics).toEqual([
      { topicId: "t1", expectedIndexId: "other-index", actualPath: ["idx", "t1"] },
    ]);
    expect(comparison.missingSources).toEqual([
      { topicId: "t1", sourceId: "ghost" },
    ]);
  });
});
