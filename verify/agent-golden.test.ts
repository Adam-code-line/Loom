/**
 * 批 4-C：Agent 确定性产出的离线评测（golden 快照，不调模型、不连库）。
 *
 * 覆盖"改提示词 / 改预计算 / 改聚类口径"后最容易静默漂移的确定性产物：
 *   - 体检报告骨架（六类问题统计 + 清单 + 建议下一步）
 *   - 每日简报骨架（正常态 + 空态）
 *   - 标签聚类与覆盖判定
 *   - 文档大纲（read_doc 的 outline 口径）
 *
 * 更新快照（确认差异是新预期行为后）：
 *   UPDATE_GOLDEN=1 npx vitest run verify/agent-golden.test.ts
 *
 * 差异排查：先看 `lint.content` / `brief.content` 的具体行，再判断是回归还是改口径。
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { check } from "./_harness";

import { buildBriefReport, buildLintReport } from "../src/lib/agent/precompute";
import { outlineOf } from "../src/lib/documents/read";
import { clusterByTags, uncoveredClusters } from "../src/lib/wiki/clustering";
import { lintWiki } from "../src/lib/wiki/lint";
import {
  BRIEF_CHANGED_DOCS,
  BRIEF_CONVERSATIONS,
  CLUSTER_DOCS,
  GOLDEN_DATE,
  LINT_DOCS,
  SAMPLE_MARKDOWN,
  SYNTHESIS_TAGS,
} from "./fixtures/agent-golden.input";

const SNAP_PATH = join(process.cwd(), "verify", "fixtures", "agent-golden.snap.json");

function buildSnapshot() {
  // 全局存在性：只有 doc-orphan / doc-dangling 真实存在，doc-deleted 不存在。
  const lint = lintWiki(LINT_DOCS, new Set(["doc-orphan", "doc-dangling"]));
  return {
    date: GOLDEN_DATE,
    lint: buildLintReport(lint, GOLDEN_DATE),
    brief: buildBriefReport({
      date: GOLDEN_DATE,
      sinceDays: 2,
      changedDocs: BRIEF_CHANGED_DOCS,
      pendingTotal: 2,
      inboxCount: 1,
      conversations: BRIEF_CONVERSATIONS,
    }),
    briefEmpty: buildBriefReport({
      date: GOLDEN_DATE,
      sinceDays: 2,
      changedDocs: [],
      pendingTotal: 0,
      inboxCount: 0,
      conversations: [],
    }),
    clusters: clusterByTags(CLUSTER_DOCS).map((cluster) => ({
      tag: cluster.tag,
      docs: cluster.docs.map((doc) => doc.id),
    })),
    uncovered: uncoveredClusters(CLUSTER_DOCS, SYNTHESIS_TAGS).map((cluster) => cluster.tag),
    outline: outlineOf(SAMPLE_MARKDOWN),
  };
}

/** 找第一处差异行，给出可读定位（避免只看到 "快照不一致"）。 */
function firstDiff(expected: string, actual: string): string {
  const a = expected.split("\n");
  const b = actual.split("\n");
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) {
      return `第 ${i + 1} 行：\n  期望：${a[i] ?? "(无)"}\n  实际：${b[i] ?? "(无)"}`;
    }
  }
  return "(无差异)";
}

const snapshot = buildSnapshot();
const serialized = `${JSON.stringify(snapshot, null, 2)}\n`;

if (process.env.UPDATE_GOLDEN === "1") {
  writeFileSync(SNAP_PATH, serialized, "utf8");
}

check(
  "golden 快照文件存在且非空",
  existsSync(SNAP_PATH) && readFileSync(SNAP_PATH, "utf8").trim().length > 0,
);

const expected = existsSync(SNAP_PATH) ? readFileSync(SNAP_PATH, "utf8") : "";
check(
  "确定性产物与 golden 快照一致（差异时先判断新行为还是回归）",
  expected === serialized ? true : (() => {
    throw new Error(
      `golden 快照不一致。\n${firstDiff(expected, serialized)}\n` +
        "确认是新预期行为后执行：UPDATE_GOLDEN=1 npx vitest run verify/agent-golden.test.ts",
    );
  })(),
);

check(
  "样本确实覆盖了多类问题（避免快照变成空报告的空转）",
  (() => {
    const kinds = new Set(
      (snapshot.lint.content.match(/### (孤儿文档|语义缺失|引用失效|幽灵双链|空壳主题页|重复主题页|缺失互链|疑似矛盾|索引页人工编辑|主题页结构缺失)/g) ?? []),
    );
    return kinds.size >= 3 && snapshot.clusters.length >= 2 && snapshot.uncovered.length >= 1;
  })(),
);
