import {
  findDuplicateTopicTarget,
  sourceSimilarity,
  TOPIC_SOURCE_JACCARD_MIN,
  TOPIC_SOURCE_MIN_OVERLAP,
} from "./topic-duplication";

/**
 * 主题页判重的评测口径（纯函数，零 IO）。
 *
 * 与检索评测（`lib/retrieval/metrics.ts`）同一思路：黄金集写在
 * `verify/fixtures/topic-golden.ts`，`pnpm eval:topics` 打报告，
 * `verify/topic-duplication.test.ts` 锁住指标算法与门槛——纯算分进 verify，
 * 不连库、不调模型。
 */

/** 评测门槛（`pnpm eval:topics` 与 verify 共用；低于即视为方案退化）。 */
export const TOPIC_EVAL_MIN_PRECISION = 0.9;
export const TOPIC_EVAL_MIN_RECALL = 0.9;
export const TOPIC_EVAL_MIN_CLUSTER_ACCURACY = 0.9;

/** 黄金集里的一条「成对关系」标注。 */
export interface TopicPairLabel {
  a: string;
  b: string;
  /** duplicate = 应被判重；distinct = 合法共存（误报会记 FP）。 */
  label: "duplicate" | "distinct";
  note?: string;
}

/** 无序对键：排序后拼接，供集合比较。 */
export function pairKey(a: string, b: string): string {
  return a <= b ? `${a}::${b}` : `${b}::${a}`;
}

export interface DetectionScore {
  /** 被标 duplicate 且判出的对。 */
  truePositives: number;
  /** 被标 distinct 却判出的对（误报）。 */
  falsePositives: number;
  /** 被标 duplicate 但没判出的对（漏报）。 */
  falseNegatives: number;
  /** 判出但对子没有标注（不进分母，只报数量）。 */
  unlabeled: number;
  precision: number;
  recall: number;
  f1: number;
  misses: string[];
  falseAlarms: string[];
}

/**
 * 判重精排（来源判据）：把「预测出的对子」与黄金集标注对照。
 *
 * 精度分母只算「标注为 distinct 的误报」——没标注的对子无法判断对错，
 * 单列 `unlabeled` 提醒补标注，不伪装成 FP。
 */
export function scoreDuplicateDetection(
  labels: readonly TopicPairLabel[],
  predicted: readonly { a: string; b: string }[],
): DetectionScore {
  const predictedKeys = new Set(predicted.map((pair) => pairKey(pair.a, pair.b)));
  const duplicateKeys = new Set(
    labels.filter((item) => item.label === "duplicate").map((item) => pairKey(item.a, item.b)),
  );
  const distinctKeys = new Set(
    labels.filter((item) => item.label === "distinct").map((item) => pairKey(item.a, item.b)),
  );

  let truePositives = 0;
  let falsePositives = 0;
  let unlabeled = 0;
  const falseAlarms: string[] = [];
  for (const key of predictedKeys) {
    if (duplicateKeys.has(key)) truePositives += 1;
    else if (distinctKeys.has(key)) {
      falsePositives += 1;
      falseAlarms.push(key);
    } else unlabeled += 1;
  }
  const misses = [...duplicateKeys].filter((key) => !predictedKeys.has(key));
  const falseNegatives = misses.length;
  const precision =
    truePositives + falsePositives === 0 ? 0 : truePositives / (truePositives + falsePositives);
  const recall =
    duplicateKeys.size === 0 ? 1 : truePositives / (truePositives + falseNegatives);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    unlabeled,
    precision,
    recall,
    f1,
    misses,
    falseAlarms,
  };
}

/** 用 fixture 的页面来源集合跑一遍来源判据（与线上同一个函数）。 */
export function predictSourceDuplicates(
  pages: readonly { id: string; sources: readonly string[] }[],
): { a: string; b: string; jaccard: number; overlap: number }[] {
  const out: { a: string; b: string; jaccard: number; overlap: number }[] = [];
  for (let i = 0; i < pages.length; i += 1) {
    for (let j = i + 1; j < pages.length; j += 1) {
      const sim = sourceSimilarity(pages[i].sources, pages[j].sources);
      if (sim.overlap >= TOPIC_SOURCE_MIN_OVERLAP && sim.jaccard >= TOPIC_SOURCE_JACCARD_MIN) {
        out.push({ a: pages[i].id, b: pages[j].id, jaccard: sim.jaccard, overlap: sim.overlap });
      }
    }
  }
  return out;
}

/** 黄金集里的簇判定用例。 */
export interface ClusterLabel {
  id: string;
  name: string;
  docs: string[];
  expected: "covered" | "merge" | "pending" | "new";
  note?: string;
}

export interface ClusterScore {
  total: number;
  correct: number;
  accuracy: number;
  mismatches: Array<{ id: string; expected: string; actual: string; note?: string }>;
}

/** 簇判定准确率：expected 与 planClusterAction 的 action 逐条对照。 */
export function scoreClusterActions(
  labels: readonly ClusterLabel[],
  actual: ReadonlyMap<string, string>,
): ClusterScore {
  const mismatches: ClusterScore["mismatches"] = [];
  for (const label of labels) {
    const got = actual.get(label.id) ?? "missing";
    if (got !== label.expected) {
      mismatches.push({ id: label.id, expected: label.expected, actual: got, note: label.note });
    }
  }
  const total = labels.length;
  const correct = total - mismatches.length;
  return { total, correct, accuracy: total === 0 ? 1 : correct / total, mismatches };
}

/** 与线上签收闸同一函数（避免评测与线上判据漂移）。 */
export function predictGateTargets(
  pages: readonly { id: string; title: string; sources: readonly string[] }[],
  probes: readonly { id: string; title: string; sources: readonly string[] }[],
): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const candidates = pages.map((page) => ({
    id: page.id,
    title: page.title,
    kind: "page" as const,
    sources: page.sources,
  }));
  for (const probe of probes) {
    const target = findDuplicateTopicTarget(
      { title: probe.title, sources: probe.sources },
      candidates,
    );
    out.set(probe.id, target?.docId ?? null);
  }
  return out;
}
