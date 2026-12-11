/**
 * 自动编译 DB 队列（B6）的纯逻辑回归。
 *
 *   npx vitest run verify/compile-queue.test.ts
 *
 * 只看不碰库的四个判定：幂等指纹、目标文案、scope 标签解析、token 汇总。
 * 入队/派发/护栏需要真库与任务队列，由冒烟脚本覆盖。
 */
import { describe, expect, it } from "vitest";

import {
  buildCompileGoal,
  fingerprintOf,
  scopeTag,
  sumTaskTokens,
} from "../src/lib/agent/compile-queue";

describe("fingerprintOf", () => {
  it("同一批文档顺序不同 / 重复 → 同一指纹（幂等键）", () => {
    expect(fingerprintOf(["b", "a"])).toBe(fingerprintOf(["a", "b"]));
    expect(fingerprintOf(["a", "a", "b"])).toBe(fingerprintOf(["b", "a"]));
  });

  it("多一篇文档 → 指纹变化（需要合并而不是跳过）", () => {
    expect(fingerprintOf(["a"])).not.toBe(fingerprintOf(["a", "b"]));
  });
});

describe("buildCompileGoal", () => {
  it("写明标签、并入优先与「只增不减」的来源口径", () => {
    const goal = buildCompileGoal("前端");
    expect(goal).toContain("「前端」");
    expect(goal).toContain("已有主题页的并入");
    expect(goal).toContain("sourceDocIds 只增不减");
  });
});

describe("scopeTag", () => {
  it("解析自动编译任务的 scope.tag", () => {
    expect(scopeTag(JSON.stringify({ tag: "前端" }))).toBe("前端");
  });

  it("坏 JSON / 空 scope / 无 tag → null（不抛错）", () => {
    expect(scopeTag("{broken")).toBeNull();
    expect(scopeTag("{}")).toBeNull();
    expect(scopeTag(null)).toBeNull();
  });
});

describe("sumTaskTokens", () => {
  it("汇总 output.stats.tokens，坏 JSON 与负数记 0", () => {
    expect(
      sumTaskTokens([
        { output: JSON.stringify({ stats: { tokens: 1200 } }) },
        { output: JSON.stringify({ stats: { tokens: 800 } }) },
        { output: "not-json" },
        { output: JSON.stringify({ stats: { tokens: -5 } }) },
        { output: "{}" },
      ]),
    ).toBe(2000);
  });
});
