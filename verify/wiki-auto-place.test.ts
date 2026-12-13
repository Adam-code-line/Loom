/**
 * 索引自动归位判定回归（docs/04-知识区与Wiki/索引树可视化维护与自动归位方案.md §4.2）。
 *
 *   npx vitest run verify/wiki-auto-place.test.ts
 *
 * 锁死四条边界：只归入已有索引、不建索引、多候选不猜、已放置节点不动。
 */
import { describe, expect, it } from "vitest";

import { INDEX_PAGE_TITLE } from "../src/lib/wiki/index-tree";
import {
  planWikiAutoPlacement,
  type AutoPlaceRow,
  type AutoPlaceTopicInput,
} from "../src/lib/wiki/index-auto-place";

const topic = (
  documentId: string,
  overrides: Partial<AutoPlaceTopicInput> = {},
): AutoPlaceTopicInput => ({
  documentId,
  folderName: null,
  folderKey: null,
  tags: [],
  ...overrides,
});

const row = (
  documentId: string,
  parentId: string | null,
  position = 0,
): AutoPlaceRow => ({ documentId, parentId, position });

describe("自动归位判定", () => {
  it("已有导航位置的主题一律不移动，即使有匹配索引", () => {
    const plan = planWikiAutoPlacement({
      topics: [topic("t1", { folderName: "技术" })],
      indexes: [{ documentId: "idx", title: "技术", originKey: null }],
      rows: [row("t1", "other")],
    });
    expect(plan.placements).toEqual([]);
    expect(plan.skipped).toEqual([{ documentId: "t1", reason: "already-placed" }]);
  });

  it("originKey 精确命中优先于标题匹配", () => {
    const plan = planWikiAutoPlacement({
      topics: [topic("t1", { folderName: "技术", folderKey: "folder:f1" })],
      indexes: [
        { documentId: "by-name", title: "技术", originKey: null },
        { documentId: "by-key", title: "工程", originKey: "folder:f1" },
      ],
      rows: [],
    });
    expect(plan.placements).toEqual([
      { documentId: "t1", parentId: "by-key", position: 0, reason: "origin-key" },
    ]);
  });

  it("索引标题等于根目录名时放置到该索引", () => {
    const plan = planWikiAutoPlacement({
      topics: [topic("t1", { folderName: "技术", folderKey: "folder:f1" })],
      indexes: [{ documentId: "idx", title: "技术", originKey: null }],
      rows: [],
    });
    expect(plan.placements).toEqual([
      { documentId: "t1", parentId: "idx", position: 0, reason: "folder-name" },
    ]);
  });

  it("索引标题等于主题标签时放置到该索引", () => {
    const plan = planWikiAutoPlacement({
      topics: [topic("t1", { tags: ["检索", "rag"] })],
      indexes: [{ documentId: "idx", title: "RAG", originKey: null }],
      rows: [],
    });
    expect(plan.placements).toEqual([
      { documentId: "t1", parentId: "idx", position: 0, reason: "tag" },
    ]);
  });

  it("多个同分候选时不猜，留在未归入", () => {
    const plan = planWikiAutoPlacement({
      topics: [topic("t1", { tags: ["检索"] })],
      indexes: [
        { documentId: "a", title: "检索", originKey: null },
        { documentId: "b", title: "检索", originKey: null },
      ],
      rows: [],
    });
    expect(plan.placements).toEqual([]);
    expect(plan.skipped).toEqual([
      { documentId: "t1", reason: "ambiguous", candidates: ["a", "b"] },
    ]);
  });

  it("没有匹配索引时不自动新建，只记 no-match", () => {
    const plan = planWikiAutoPlacement({
      topics: [topic("t1", { folderName: "冷门目录", folderKey: "folder:f9" })],
      indexes: [{ documentId: "idx", title: "技术", originKey: null }],
      rows: [],
    });
    expect(plan.placements).toEqual([]);
    expect(plan.skipped).toEqual([{ documentId: "t1", reason: "no-match" }]);
  });

  it("全局《知识库索引》快照不作为自动归位目标", () => {
    const plan = planWikiAutoPlacement({
      topics: [topic("t1", { tags: ["知识库索引"] })],
      indexes: [{ documentId: "snap", title: INDEX_PAGE_TITLE, originKey: null }],
      rows: [],
    });
    expect(plan.placements).toEqual([]);
    expect(plan.skipped[0].reason).toBe("no-match");
  });

  it("同一批多个主题追加在已有兄弟之后，顺序递增", () => {
    const plan = planWikiAutoPlacement({
      topics: [
        topic("t1", { folderName: "技术" }),
        topic("t2", { folderName: "技术" }),
      ],
      indexes: [{ documentId: "idx", title: "技术", originKey: null }],
      rows: [row("old", "idx", 3)],
    });
    expect(plan.placements).toEqual([
      { documentId: "t1", parentId: "idx", position: 4, reason: "folder-name" },
      { documentId: "t2", parentId: "idx", position: 5, reason: "folder-name" },
    ]);
  });

  it("标题归一后比较：大小写 / 空格 / 标点不影响命中", () => {
    const plan = planWikiAutoPlacement({
      topics: [topic("t1", { tags: ["rag 检索"] })],
      indexes: [{ documentId: "idx", title: "RAG检索", originKey: null }],
      rows: [],
    });
    expect(plan.placements[0]).toMatchObject({ parentId: "idx", reason: "tag" });
  });
});
