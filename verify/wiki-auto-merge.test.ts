/**
 * 确定性自动并入回归（docs/04-知识区与Wiki/主题页编译一致性与自动化方案.md §12.4）。
 *
 *   npx vitest run verify/wiki-auto-merge.test.ts
 *
 * 这里只锁纯函数口径：唯一命中才自动补来源，并列一律交给编译任务判断；
 * 自动补入的来源同时进 autoSourceDocIds 名册，撤销按名册两列同步移除（M11）。
 * DB 取数与写回属于验收脚本范畴（见 AGENTS §2 的两类脚本约定）。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  pickDeterministicMerges,
  type AutoMergeDocRef,
  type AutoMergeTopicRef,
} from "../src/lib/wiki/auto-merge";
import { mergeAutoSourceIds, removeAutoSourceIds } from "../src/lib/wiki/sources";

const doc = (id: string, tags: string[]): AutoMergeDocRef => ({
  id,
  tags,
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

  it("有效标签参与判定，标签归一大小写", () => {
    const assignments = pickDeterministicMerges({
      docs: [doc("d1", ["React", "前端"])],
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

describe("自动并入名册（M11）", () => {
  it("新增来源同时进两列，已声明的来源不再进自动名册", () => {
    const first = mergeAutoSourceIds(["d0"], [], ["d1", "d2"]);
    expect(first.sourceDocIds).toEqual(["d0", "d1", "d2"]);
    expect(first.autoSourceDocIds).toEqual(["d1", "d2"]);
    expect(first.addedIds).toEqual(["d1", "d2"]);

    const second = mergeAutoSourceIds(["d0"], ["d0"], ["d0", "d3"]);
    expect(second.addedIds).toEqual(["d3"]);
    expect(second.autoSourceDocIds).toEqual(["d0", "d3"]);
  });

  it("自引 id 永不并入，也不进自动名册", () => {
    const merged = mergeAutoSourceIds([], [], ["t1", "d1"], "t1");
    expect(merged.sourceDocIds).toEqual(["d1"]);
    expect(merged.autoSourceDocIds).toEqual(["d1"]);
  });

  it("撤销只动自动名册里的 id，两列同步移除", () => {
    const undone = removeAutoSourceIds(["d0", "d1"], ["d1"], "d1");
    expect(undone.removed).toBe(true);
    expect(undone.sourceDocIds).toEqual(["d0"]);
    expect(undone.autoSourceDocIds).toEqual([]);
  });

  it("人工 / 签收写入的来源不可撤销", () => {
    const refused = removeAutoSourceIds(["d0"], ["d1"], "d0");
    expect(refused.removed).toBe(false);
    expect(refused.sourceDocIds).toEqual(["d0"]);
    expect(refused.autoSourceDocIds).toEqual(["d1"]);
  });

  it("双列 CAS 与撤销事件仍在（守卫）", () => {
    const sourcesSrc = readFileSync("src/lib/wiki/sources.ts", "utf8");
    // 两列同一次 updateMany：where 匹配旧值、data 同时写新值。
    expect(sourcesSrc.includes("autoSourceDocIds: row.autoSourceDocIds")).toBe(true);
    expect(sourcesSrc.includes("autoSourceDocIds: JSON.stringify")).toBe(true);
    expect(sourcesSrc.includes('logEvent("wiki.merge.auto_undo"')).toBe(true);
    // 每日兜底按篇留痕（撤销对账的依据）。
    const sweepSrc = readFileSync("src/lib/wiki/auto-merge.ts", "utf8");
    expect(sweepSrc.includes("result.addedIds")).toBe(true);
  });
});
