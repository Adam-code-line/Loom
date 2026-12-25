import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  effectiveSources,
  findDuplicateTopicTarget,
  isSourceDuplicate,
  planClusterAction,
  sourceSimilarity,
} from "../src/lib/wiki/topic-duplication";
import {
  predictGateTargets,
  predictSourceDuplicates,
  scoreClusterActions,
  scoreDuplicateDetection,
  TOPIC_EVAL_MIN_CLUSTER_ACCURACY,
  TOPIC_EVAL_MIN_PRECISION,
  TOPIC_EVAL_MIN_RECALL,
} from "../src/lib/wiki/topic-eval";
import {
  TOPIC_GOLDEN_CLUSTERS,
  TOPIC_GOLDEN_PAGES,
  TOPIC_GOLDEN_PAIRS,
  TOPIC_GOLDEN_PROBES,
} from "./fixtures/topic-golden";

/**
 * 主题页判重口径守卫（`主题页重复编译防护与合并方案` §4.0/§4.1/§4.3/§4.4）。
 *
 * 这里不连库、不调模型：算分与判据都是纯函数，真实链路在
 * `pnpm eval:topics`（人工看报告）与 Agent 冒烟里跑。
 */

describe("来源相似度口径", () => {
  it("Jaccard / 包含度按集合计算，空集合记 0", () => {
    const sim = sourceSimilarity(["a", "b", "c"], ["a", "b", "d", "e"]);
    expect(sim.overlap).toBe(2);
    expect(sim.jaccard).toBeCloseTo(2 / 5);
    expect(sim.containmentLeft).toBeCloseTo(2 / 3);
    expect(sim.containmentRight).toBeCloseTo(2 / 4);
    expect(sourceSimilarity([], []).jaccard).toBe(0);
    expect(sourceSimilarity(["a"], []).containmentLeft).toBe(0);
  });

  it("阈值：交集 ≥ 2 且 Jaccard ≥ 0.8 才算同源", () => {
    expect(isSourceDuplicate(["a", "b", "c"], ["a", "b", "c"])).toBe(true);
    expect(isSourceDuplicate(["x1", "x2", "x3", "x4", "x5"], ["x1", "x2", "x3", "x4"])).toBe(true);
    // 交集只有 1：小集合偶然重合不算。
    expect(isSourceDuplicate(["a", "b"], ["a", "c"])).toBe(false);
    // 交集 2 但 Jaccard 0.4：大集合小交集不算。
    expect(isSourceDuplicate(["w1", "w2", "w3", "w4", "w5"], ["w1", "w2"])).toBe(false);
  });

  it("有效来源 = 声明 ∪ 正文 [docId] 引用（去重保序）", () => {
    const sources = effectiveSources({
      sourceDocIds: ["doc_aaaaaa", "doc_bbbbbb"],
      content: "结论见 doc_bbbbbb 与 doc_cccccc，示例 doc_zzz 太短不算。",
    });
    expect(sources).toEqual(["doc_aaaaaa", "doc_bbbbbb", "doc_cccccc"]);
  });
});

describe("簇覆盖判定", () => {
  it("黄金集的每个簇都得到期望结论", () => {
    for (const cluster of TOPIC_GOLDEN_CLUSTERS) {
      const plan = planClusterAction(cluster.docs, cluster.candidates);
      expect(plan.action, `${cluster.id} ${cluster.name}：${cluster.note ?? ""}`).toBe(
        cluster.expected,
      );
    }
  });

  it("覆盖 / 并入时列出簇内未声明的文档", () => {
    const plan = planClusterAction(["d1", "d2", "d3", "d4", "m8"], [
      { id: "p10", title: "体检汇总", kind: "page", sources: ["d1", "d2", "d3", "d4", "d5"] },
    ]);
    expect(plan.action).toBe("merge");
    expect(plan.missing).toEqual(["m8"]);
    expect(plan.overlap).toBe(4);

    const full = planClusterAction(["d1", "d2", "d3"], [
      { id: "p12", title: "体检小结", kind: "page", sources: ["d1", "d2", "d3", "d6"] },
    ]);
    expect(full.action).toBe("covered");
    expect(full.missing).toEqual([]);
  });

  it("标签只作辅助：同标签不同来源仍然是 new，但会出现在 sameTag 里", () => {
    const plan = planClusterAction(
      ["y1", "y2", "y3"],
      [{ id: "p7", title: "团队协作", kind: "page", sources: ["z1", "z2", "z3"], tags: ["定价"] }],
      "定价",
    );
    expect(plan.action).toBe("new");
    expect(plan.sameTag.map((item) => item.id)).toEqual(["p7"]);
  });

  it("正式页优先于提案：两路都命中时并入已有页而不是等提案", () => {
    const plan = planClusterAction(["d1", "d2", "d3"], [
      { id: "prop", title: "体检汇编", kind: "proposal", sources: ["d1", "d2", "d3"] },
      { id: "page", title: "体检报告", kind: "page", sources: ["d1", "d2", "d3"] },
    ]);
    expect(plan.target?.id).toBe("page");
    expect(plan.action).toBe("covered");
  });
});

describe("签收 / 转正闸", () => {
  it("来源完全一致但标题不同 → 命中已有页；无关请求放行", () => {
    const candidates = TOPIC_GOLDEN_PAGES.map((page) => ({
      id: page.id,
      title: page.title,
      kind: "page" as const,
      sources: page.sources,
    }));
    const hit = findDuplicateTopicTarget(
      { title: "复盘", sources: ["w1", "w2", "w3", "w4", "w5"] },
      candidates,
    );
    expect(hit?.docId).toBe("p8");
    expect(hit?.matchedBy).toBe("source");

    const miss = findDuplicateTopicTarget(
      { title: "全新主题", sources: ["q1", "q2", "q3"] },
      candidates,
    );
    expect(miss).toBeNull();
  });

  it("草稿 / 提案不构成 409（它们还没落库）", () => {
    const hit = findDuplicateTopicTarget(
      { title: "体检报告", sources: ["d1", "d2", "d3"] },
      [{ id: "draft1", title: "体检草稿", kind: "draft", sources: ["d1", "d2", "d3"] }],
    );
    expect(hit).toBeNull();
  });

  it("黄金集探针：命中目标与预期一致", () => {
    const pages = TOPIC_GOLDEN_PAGES.map((page) => ({
      id: page.id,
      title: page.title,
      sources: page.sources,
    }));
    const probes = TOPIC_GOLDEN_PROBES.map((probe) => ({
      id: probe.id,
      title: probe.title,
      sources: probe.sources,
    }));
    const actual = predictGateTargets(pages, probes);
    for (const probe of TOPIC_GOLDEN_PROBES) {
      expect(actual.get(probe.id), `${probe.id} ${probe.note}`).toBe(probe.expectTarget);
    }
  });
});

describe("评测指标（pnpm eval:topics 的算分）", () => {
  const predicted = predictSourceDuplicates(
    TOPIC_GOLDEN_PAGES.map((page) => ({ id: page.id, sources: page.sources })),
  );
  const detection = scoreDuplicateDetection(TOPIC_GOLDEN_PAIRS, predicted);

  it("回归事故原型：判重精确率 / 召回率不低于门槛", () => {
    expect(detection.truePositives).toBe(2);
    expect(detection.falseNegatives).toBe(0);
    expect(detection.falsePositives).toBe(0);
    expect(detection.precision).toBeGreaterThanOrEqual(TOPIC_EVAL_MIN_PRECISION);
    expect(detection.recall).toBeGreaterThanOrEqual(TOPIC_EVAL_MIN_RECALL);
    expect(detection.unlabeled).toBe(0);
  });

  it("簇判定准确率不低于门槛", () => {
    const actual = new Map(
      TOPIC_GOLDEN_CLUSTERS.map((cluster) => [
        cluster.id,
        planClusterAction(cluster.docs, cluster.candidates).action,
      ]),
    );
    const score = scoreClusterActions(TOPIC_GOLDEN_CLUSTERS, actual);
    expect(score.accuracy).toBeGreaterThanOrEqual(TOPIC_EVAL_MIN_CLUSTER_ACCURACY);
    expect(score.mismatches).toEqual([]);
  });

  it("误报会体现在 precision 上（指标本身可信）", () => {
    const fake = scoreDuplicateDetection(TOPIC_GOLDEN_PAIRS, [
      { a: "p1", b: "p2" },
      // 故意把合法共存的 p6/p7 判成重复。
      { a: "p6", b: "p7" },
    ]);
    expect(fake.falsePositives).toBe(1);
    expect(fake.precision).toBeCloseTo(0.5);
    expect(fake.recall).toBeCloseTo(0.5);
    expect(fake.falseAlarms).toContain("p6::p7");
  });
});

describe("黄金集自检", () => {
  it("页面 id 唯一、成对标注与探针都指向存在的页面", () => {
    const ids = new Set(TOPIC_GOLDEN_PAGES.map((page) => page.id));
    expect(ids.size).toBe(TOPIC_GOLDEN_PAGES.length);
    for (const pair of TOPIC_GOLDEN_PAIRS) {
      expect(ids.has(pair.a), `缺页面：${pair.a}`).toBe(true);
      expect(ids.has(pair.b), `缺页面：${pair.b}`).toBe(true);
      expect((pair.note ?? "").trim().length).toBeGreaterThan(0);
    }
    for (const probe of TOPIC_GOLDEN_PROBES) {
      if (probe.expectTarget) expect(ids.has(probe.expectTarget)).toBe(true);
    }
    for (const cluster of TOPIC_GOLDEN_CLUSTERS) {
      expect(cluster.candidates.length, `${cluster.id} 缺候选`).toBeGreaterThan(0);
    }
  });
});

describe("架构守卫：判重口径单一来源", () => {
  const ROOT = join(import.meta.dirname, "..");
  const modulePath = join(ROOT, "src", "lib", "wiki", "topic-duplication.ts");

  it("topic-duplication 保持零 IO（不 import 数据库 / prisma）", () => {
    const src = readFileSync(modulePath, "utf8");
    expect(src.includes("@/lib/db")).toBe(false);
    expect(src.includes("@prisma/client")).toBe(false);
  });

  it("阈值只在领域模块定义一次（调用点不写字面量）", () => {
    const src = readFileSync(modulePath, "utf8");
    expect(src).toContain("TOPIC_SOURCE_JACCARD_MIN");
    expect(src).toContain("TOPIC_CLUSTER_CONTAINMENT_MIN");
    expect(src).toContain("TOPIC_MEGA_PAGE_RATIO");
  });
});
