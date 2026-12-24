/**
 * 检索评测口径守卫（A1）：指标算法、黄金集解析、黄金集自检。
 *
 * 对应 `docs/00-总览与理念/对标WeKnora与screenpipe的第二大脑补全方向.md` §五 A1。
 * 这里**不连库、不调模型**：只锁"算分"与"锚解析"的契约，真实链路由
 * `pnpm eval:retrieval` 跑（脚本属于"涉及数据库操作"的验收，按测试边界约定放 scripts/）。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { normalizeAnchor, resolveGoldenCases } from "../src/lib/retrieval/golden";
import { DEFAULT_EVAL_K, evaluateCase, formatRate, summarizeEval } from "../src/lib/retrieval/metrics";
import { RETRIEVAL_GOLDEN } from "./fixtures/retrieval-golden.input";

describe("检索评测指标", () => {
  it("recall@k 按期望集合覆盖率计算，期望两篇命中一篇记 0.5", () => {
    const result = evaluateCase({ query: "q", expected: ["a", "b"] }, ["x", "a"], 10);
    expect(result?.recall).toBe(0.5);
    expect(result?.hit).toBe(true);
  });

  it("MRR 取第一篇命中的名次倒数：第一名 1、第二名 0.5、未命中 0", () => {
    expect(evaluateCase({ query: "q", expected: ["a"] }, ["a"], 10)?.rr).toBe(1);
    expect(evaluateCase({ query: "q", expected: ["a"] }, ["x", "a"], 10)?.rr).toBe(0.5);
    expect(evaluateCase({ query: "q", expected: ["a"] }, ["x", "y"], 10)?.rr).toBe(0);
    expect(evaluateCase({ query: "q", expected: ["a"] }, ["x", "a"], 10)?.firstHitRank).toBe(2);
    expect(evaluateCase({ query: "q", expected: ["a"] }, ["x"], 10)?.firstHitRank).toBeNull();
  });

  it("k 是硬截断：k=1 时第二名命中不算", () => {
    const result = evaluateCase({ query: "q", expected: ["a"] }, ["x", "a"], 1);
    expect(result?.hit).toBe(false);
    expect(result?.recall).toBe(0);
    expect(result?.ranked).toEqual(["x", "a"]);
  });

  it("k=0 与空结果都不炸，且都算未命中", () => {
    expect(evaluateCase({ query: "q", expected: ["a"] }, ["a"], 0)?.hit).toBe(false);
    expect(evaluateCase({ query: "q", expected: ["a"] }, [], 10)?.hit).toBe(false);
  });

  it("期望集合为空返回 null（黄金集失效不能伪装成 0 分）", () => {
    expect(evaluateCase({ query: "q", expected: [] }, ["a"], 10)).toBeNull();
  });

  it("重复的 ranked / expected 不影响分数上界", () => {
    const result = evaluateCase({ query: "q", expected: ["a", "a"] }, ["a", "a"], 10);
    expect(result?.recall).toBe(1);
    expect(result?.expected).toEqual(["a"]);
  });

  it("汇总忽略不可评价用例，misses 只列未命中", () => {
    const cases = [
      evaluateCase({ query: "命中", expected: ["a"] }, ["a"], 10),
      evaluateCase({ query: "未命中", expected: ["b"] }, [], 10),
    ].filter((item) => item !== null);
    const summary = summarizeEval(cases, 10);
    expect(summary?.cases).toBe(2);
    expect(summary?.hitRate).toBe(0.5);
    expect(summary?.mrr).toBe(0.5);
    expect(summary?.emptyRate).toBe(0.5);
    expect(summary?.misses).toEqual(["未命中"]);
  });

  it("空批次返回 null，不产出 NaN", () => {
    expect(summarizeEval([], DEFAULT_EVAL_K)).toBeNull();
  });

  it("百分比格式固定一位小数", () => {
    expect(formatRate(0)).toBe("0.0%");
    expect(formatRate(0.5)).toBe("50.0%");
    expect(formatRate(1)).toBe("100.0%");
  });
});

describe("黄金集锚解析", () => {
  const docs = [
    { id: "d1", title: "体检报告 2026-12-23" },
    { id: "d2", title: "体检报告 2026-12-06" },
    { id: "d3", title: "今日上下文 2026-12-03" },
    { id: "d4", title: "今日上下文 2026-12-06" },
  ];

  it("标题归一：忽略大小写与全角空格", () => {
    expect(normalizeAnchor("Access-Control-Max-Age")).toBe("access-control-max-age");
    expect(normalizeAnchor("今日  上下文")).toBe("今日上下文");
    expect(normalizeAnchor("　全角空格　")).toBe("全角空格");
  });

  it("精确锚只命中一篇", () => {
    const resolution = resolveGoldenCases(
      [{ query: "q", expectTitles: ["体检报告 2026-12-23"] }],
      docs,
    );
    expect(resolution.cases[0].expected).toEqual(["d1"]);
    expect(resolution.scoreable).toBe(1);
  });

  it("短锚命中多篇时全部计入期望，并标 ambiguous", () => {
    const resolution = resolveGoldenCases([{ query: "q", expectTitles: ["今日上下文"] }], docs);
    expect(resolution.cases[0].expected.sort()).toEqual(["d3", "d4"]);
    expect(resolution.cases[0].ambiguousAnchors).toEqual(["今日上下文"]);
  });

  it("锚全部失效的用例不参与评分，并列出失效锚", () => {
    const resolution = resolveGoldenCases(
      [{ query: "改过名的文档", expectTitles: ["已经不存在的标题"] }],
      docs,
    );
    expect(resolution.scoreable).toBe(0);
    expect(resolution.unscoreable).toEqual(["改过名的文档"]);
    expect(resolution.missingAnchors).toEqual(["已经不存在的标题"]);
  });

  it("同一用例多锚命中部分重叠时取并集去重", () => {
    const resolution = resolveGoldenCases(
      [{ query: "q", expectTitles: ["体检报告", "2026-12-23"] }],
      docs,
    );
    // 「体检报告」命中 d1/d2，「2026-12-23」只命中 d1；并集去重后仍是两篇。
    expect(resolution.cases[0].expected).toEqual(["d1", "d2"]);
  });

  it("空锚不会匹配到任何文档（防止空串 includes 全命中）", () => {
    const resolution = resolveGoldenCases([{ query: "q", expectTitles: ["  "] }], docs);
    expect(resolution.scoreable).toBe(0);
  });
});

describe("黄金集自检（防止黄金集本身腐化）", () => {
  it("至少 20 条，且 query 非空不重复", () => {
    expect(RETRIEVAL_GOLDEN.length).toBeGreaterThanOrEqual(20);
    const queries = RETRIEVAL_GOLDEN.map((item) => item.query.trim());
    expect(queries.every((query) => query.length > 0)).toBe(true);
    expect(new Set(queries).size).toBe(queries.length);
  });

  it("每条都有期望锚与 note（无锚无法评分，无 note 后人不敢改）", () => {
    for (const item of RETRIEVAL_GOLDEN) {
      expect(item.expectTitles.length, `缺 expectTitles：${item.query}`).toBeGreaterThan(0);
      expect((item.note ?? "").trim().length, `缺 note：${item.query}`).toBeGreaterThan(0);
    }
  });

  it("问句不直接包含 4 字以上的期望标题（否则是考原题复现）", () => {
    const offenders = RETRIEVAL_GOLDEN.flatMap((item) =>
      item.expectTitles
        .filter((title) => title.trim().length >= 4 && item.query.includes(title))
        .map((title) => `${item.query} ⊃ ${title}`),
    );
    expect(offenders, offenders.join("; ")).toEqual([]);
  });

  it("fixture 的锚在当前仓库的合成文档上可解析（不依赖真实库）", () => {
    const syntheticDocs = RETRIEVAL_GOLDEN.flatMap((item) =>
      item.expectTitles.map((title, index) => ({ id: `${item.query}#${index}`, title })),
    );
    const resolution = resolveGoldenCases(RETRIEVAL_GOLDEN, syntheticDocs);
    expect(resolution.scoreable).toBe(RETRIEVAL_GOLDEN.length);
    expect(resolution.missingAnchors).toEqual([]);
  });
});

/**
 * R1 检索链收口的架构守卫（方案 §六 R1、§七 批 1）。
 *
 * 收口的价值全在"外部只 import 一个入口"：一旦有人深导入
 * `@/lib/retrieval/pack-render`，A2 加重排时就又要去改第二处调用点。
 */
describe("R1 检索链收口", () => {
  const ROOT = join(import.meta.dirname, "..");
  const RETRIEVAL_DIR = join(ROOT, "src", "lib", "retrieval");

  it("旧的四个分散文件已不存在（不许把旧入口复活成第二套）", () => {
    const legacy = [
      "src/lib/documents/search.ts",
      "src/lib/context/vector-store.ts",
      "src/lib/chat/context-pack.ts",
      "src/lib/chat/context-pack-render.ts",
    ];
    expect(legacy.filter((path) => existsSync(join(ROOT, path)))).toEqual([]);
  });

  it("src 下的调用点只 import 入口，不深导入 retrieval 子文件", () => {
    const srcRoot = join(ROOT, "src");
    const deep = readdirSync(srcRoot, { recursive: true })
      .map((entry) => join(srcRoot, String(entry)))
      .filter((file) => /\.(ts|tsx)$/.test(file))
      .filter((file) => !file.startsWith(RETRIEVAL_DIR))
      .filter((file) => readFileSync(file, "utf8").includes('from "@/lib/retrieval/'));
    expect(deep.map((file) => relative(ROOT, file))).toEqual([]);
  });

  it("pack-render 保持零 IO（vitest 可直接测，不拉数据库）", () => {
    const src = readFileSync(join(RETRIEVAL_DIR, "pack-render.ts"), "utf8");
    expect(src.includes("@/lib/db")).toBe(false);
    expect(src.includes("@prisma/client")).toBe(false);
  });
});
