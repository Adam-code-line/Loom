/**
 * 矛盾候选检测（Wiki 能力补强 P0-2）回归：纯函数直测，不连库。
 *
 *   npx vitest run verify/wiki-conflict.test.ts
 *
 * 覆盖：
 *   1. 数值冲突 / 极性冲突 / 反义冲突各自能命中
 *   2. 同义复述与无关段落不误报
 *   3. 与段落去重联动：矛盾段保留并加标记，普通重复段丢弃
 */
import { describe, expect, it } from "vitest";

import { conflictMarker, detectConflict, extractNumbers } from "../src/lib/wiki/conflict";
import { filterDuplicateParagraphs } from "../src/lib/wiki/upsert";
import { splitParagraphs } from "../src/lib/wiki/text-similarity";

describe("detectConflict", () => {
  it("数值冲突：同一句话但关键数字不同", () => {
    const signal = detectConflict("2024 年团队营收是 100 万。", "2024 年团队营收是 200 万。");
    expect(signal?.kind).toBe("numeric");
    expect(signal?.detail).toContain("100");
    expect(signal?.detail).toContain("200");
  });

  it("极性冲突：一正一反", () => {
    const signal = detectConflict("我们采用分层定价策略。", "我们不采用分层定价策略。");
    expect(signal?.kind).toBe("polarity");
  });

  it("反义冲突：增加 vs 减少", () => {
    const signal = detectConflict("建议增加广告投入。", "建议减少广告投入。");
    expect(signal?.kind).toBe("conclusion");
  });

  it("同义复述不误报（词面重合但方向一致）", () => {
    expect(detectConflict("我们采用分层定价，按用量计费。", "定价策略采用分层定价，按用量计费。")).toBeNull();
  });

  it("无关段落不误报（词面重合低于门槛）", () => {
    expect(detectConflict("发货由第三方物流承担。", "文档体检每周跑一次。")).toBeNull();
  });

  it("extractNumbers：百分比、小数、日期", () => {
    expect(extractNumbers("增长 12.5%，截止 2026-12-09")).toEqual(["12.5%", "2026-12-09"]);
  });
});

describe("矛盾与去重联动", () => {
  const EXISTING = "2024 年团队营收是 100 万。";

  it("相似但矛盾：保留新段并加「待确认」标记，不覆盖旧结论", () => {
    const result = filterDuplicateParagraphs(EXISTING, "2024 年团队营收是 200 万。");
    expect(result.kept).toBe(1);
    expect(result.dropped).toBe(0);
    expect(result.conflicts).toHaveLength(1);
    expect(result.content).toContain("200 万");
    expect(result.content).toContain("待确认");
    expect(result.content).toContain("⚠");
  });

  it("普通重复：照旧丢弃，不产生矛盾标记", () => {
    const result = filterDuplicateParagraphs(
      "我们对定价策略的结论是分层定价，按用量计费。",
      "定价策略的结论：我们采用分层定价、按用量计费的方式。",
    );
    expect(result.kept).toBe(0);
    expect(result.dropped).toBe(1);
    expect(result.conflicts).toHaveLength(0);
    expect(result.content).toBe("");
  });

  it("conflictMarker：带对照对象与原因", () => {
    const marker = conflictMarker({ kind: "numeric", detail: "数值不一致" }, "《定价策略》");
    expect(marker).toContain("《定价策略》");
    expect(marker).toContain("待确认");
  });

  it("splitParagraphs 从 text-similarity 导出，行为不变", () => {
    expect(splitParagraphs("甲\n\n乙")).toEqual(["甲", "乙"]);
  });
});
