/**
 * 确定性自动并入回归（docs/04-知识区与Wiki/主题页编译一致性与自动化方案.md §12.4）。
 *
 *   npx vitest run verify/wiki-auto-merge.test.ts
 *
 * 这里只锁纯函数口径：唯一命中才自动补来源，并列一律交给编译任务判断。
 * DB 取数与写回属于验收脚本范畴（见 AGENTS §2 的两类脚本约定）。
 */
import { describe, expect, it } from "vitest";

import {
  pickDeterministicMerges,
  type AutoMergeDocRef,
  type AutoMergeTopicRef,
} from "../src/lib/wiki/auto-merge";

const doc = (id: string, tags: string[], aiTags: string[] = []): AutoMergeDocRef => ({
  id,
  tags,
  aiTags,
});

const topic = (
  id: string,
  tags: string[],
  partial: Partial<AutoMergeTopicRef> = {},
): AutoMergeTopicRef => ({
  id,
  tags,
  pinned: false,
  updatedAt: 0,
  sourceDocIds: [],
  ...partial,
});

describe("确定性自动并入", () => {
  it("标签唯一命中一个主题时并入该主题", () => {
    const assignments = pickDeterministicMerges({
      docs: [doc("d1", ["前端"])],
      topics: [topic("t1", ["前端"])],
    });
    expect(assignments).toEqual([{ docId: "d1", topicId: "t1" }]);
  });

  it("交集数不同时并入交集最多的主主题", () => {
    const assignments = pickDeterministicMerges({
      docs: [doc("d1", ["前端", "浏览器"])],
      topics: [topic("t1", ["前端"]), topic("t2", ["前端", "浏览器"])],
    });
    expect(assignments).toEqual([{ docId: "d1", topicId: "t2" }]);
  });

  it("多个主题交集数并列时不自动并入，留给编译任务判断", () => {
    const assignments = pickDeterministicMerges({
      docs: [doc("d1", ["AI"])],
      topics: [topic("t1", ["AI"]), topic("t2", ["AI"])],
    });
    expect(assignments).toEqual([]);
  });

  it("已被任一主题声明为来源的文档不再并入", () => {
    const assignments = pickDeterministicMerges({
      docs: [doc("d1", ["前端"])],
      topics: [
        topic("t1", ["前端"], { sourceDocIds: ["d1"] }),
        topic("t2", ["前端", "安全"]),
      ],
    });
    expect(assignments).toEqual([]);
  });

  it("无标签、未命中或只有伪标签的文档不产生并入", () => {
    const assignments = pickDeterministicMerges({
      docs: [doc("d1", []), doc("d2", ["后端"]), doc("d3", ["主题页"])],
      topics: [topic("t1", ["前端"])],
    });
    expect(assignments).toEqual([]);
  });

  it("AI 标签与人工标签合并后参与判定，标签归一大小写", () => {
    const assignments = pickDeterministicMerges({
      docs: [doc("d1", ["React"], ["前端"])],
      topics: [topic("t1", ["react", "前端"], { pinned: true })],
    });
    expect(assignments).toEqual([{ docId: "d1", topicId: "t1" }]);
  });

  it("同一篇文档只并入一个主主题", () => {
    const assignments = pickDeterministicMerges({
      docs: [doc("d1", ["前端", "浏览器", "安全"])],
      topics: [
        topic("t1", ["前端"], { updatedAt: 10 }),
        topic("t2", ["浏览器", "安全"], { updatedAt: 5 }),
      ],
    });
    expect(assignments).toEqual([{ docId: "d1", topicId: "t2" }]);
  });
});
