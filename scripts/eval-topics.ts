/**
 * 主题页判重评测（`主题页重复编译防护与合并方案` §六「度量」）。
 *
 *   pnpm eval:topics
 *
 * 与 `pnpm eval:retrieval` 同一套思路：黄金集 + 指标 + 退出码，
 * `verify/topic-duplication.test.ts` 锁住算分与阈值，这里给人看报告。
 *
 * 与其他 probe 的区别：本评测**完全不连库、不调模型**——判据都是纯函数
 * （`lib/wiki/topic-duplication.ts`），所以它能在任何环境稳定复现，
 * 也能在改阈值前后对比同一份黄金集的精确率 / 召回率 / 簇判定准确率。
 */

import process from "node:process";

import {
  findDuplicateTopicTarget,
  planClusterAction,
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
} from "../verify/fixtures/topic-golden";

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function main(): void {
  console.log("");
  console.log(`黄金集  页面 ${TOPIC_GOLDEN_PAGES.length} 篇 / 成对标注 ${TOPIC_GOLDEN_PAIRS.length} 条 / 簇 ${TOPIC_GOLDEN_CLUSTERS.length} 个`);
  console.log("");

  /* ------------------------------ 判重 ------------------------------ */
  const predicted = predictSourceDuplicates(
    TOPIC_GOLDEN_PAGES.map((page) => ({ id: page.id, sources: page.sources })),
  );
  const detection = scoreDuplicateDetection(TOPIC_GOLDEN_PAIRS, predicted);
  console.log("—— 判重（来源 Jaccard ≥ 0.8 且交集 ≥ 2）——");
  for (const pair of TOPIC_GOLDEN_PAIRS) {
    const hit = predicted.some(
      (item) =>
        (item.a === pair.a && item.b === pair.b) || (item.a === pair.b && item.b === pair.a),
    );
    const verdict = pair.label === "duplicate" ? (hit ? "命中" : "漏报") : hit ? "误报" : "正确放行";
    console.log(`${verdict} | ${pair.a} ~ ${pair.b} | ${pair.note ?? ""}`);
  }
  console.log(
    `精确率 ${percent(detection.precision)}  召回率 ${percent(detection.recall)}  F1 ${detection.f1.toFixed(3)}` +
      `  （TP ${detection.truePositives} / FP ${detection.falsePositives} / FN ${detection.falseNegatives}，未标注 ${detection.unlabeled}）`,
  );
  console.log("");

  /* ------------------------------ 覆盖判定 ------------------------------ */
  const actualActions = new Map(
    TOPIC_GOLDEN_CLUSTERS.map((cluster) => [
      cluster.id,
      planClusterAction(cluster.docs, cluster.candidates).action,
    ]),
  );
  const clusterScore = scoreClusterActions(TOPIC_GOLDEN_CLUSTERS, actualActions);
  console.log("—— 簇覆盖判定 ——");
  for (const cluster of TOPIC_GOLDEN_CLUSTERS) {
    console.log(
      `${cluster.id} | 期望 ${cluster.expected} / 实际 ${actualActions.get(cluster.id)} | ${cluster.name}：${cluster.note ?? ""}`,
    );
  }
  console.log(`准确率 ${percent(clusterScore.accuracy)}（${clusterScore.correct}/${clusterScore.total}）`);
  console.log("");

  /* ------------------------------ 签收闸 ------------------------------ */
  const gates = predictGateTargets(
    TOPIC_GOLDEN_PAGES.map((page) => ({ id: page.id, title: page.title, sources: page.sources })),
    TOPIC_GOLDEN_PROBES.map((probe) => ({
      id: probe.id,
      title: probe.title,
      sources: probe.sources,
    })),
  );
  console.log("—— 签收 / 转正闸 ——");
  let gateMatches = 0;
  for (const probe of TOPIC_GOLDEN_PROBES) {
    const actual = gates.get(probe.id) ?? null;
    const ok = actual === probe.expectTarget;
    if (ok) gateMatches += 1;
    console.log(
      `${ok ? "符合" : "偏离"} | ${probe.id} | 期望 ${probe.expectTarget ?? "放行"} / 实际 ${actual ?? "放行"} | ${probe.note}`,
    );
  }
  console.log("");

  const gateAccuracy = TOPIC_GOLDEN_PROBES.length === 0 ? 1 : gateMatches / TOPIC_GOLDEN_PROBES.length;
  const failed =
    detection.precision < TOPIC_EVAL_MIN_PRECISION ||
    detection.recall < TOPIC_EVAL_MIN_RECALL ||
    clusterScore.accuracy < TOPIC_EVAL_MIN_CLUSTER_ACCURACY ||
    gateAccuracy < TOPIC_EVAL_MIN_CLUSTER_ACCURACY;
  if (failed) {
    console.log("结论：低于门槛（判重精确率 / 召回率 / 簇判定准确率 / 闸门准确率至少 90%）");
    process.exitCode = 1;
    return;
  }
  console.log("结论：通过（判重与覆盖判定均达到门槛）");
  // 未命中的重复对单独列出，方便补黄金集或调阈值时定位。
  if (detection.misses.length > 0) console.log(`漏报对：${detection.misses.join("，")}`);
  if (detection.falseAlarms.length > 0) console.log(`误报对：${detection.falseAlarms.join("，")}`);
}

main();
