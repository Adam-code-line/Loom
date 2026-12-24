/**
 * 批 4-A（质量闭环）回归与守卫：
 *   - `summarizeKindQuality`：按任务类型聚合签收率 / 被编辑率 / 拒绝原因 Top；
 *   - 读模型与页面接线：页面不自拼聚合口径（走 `loadAgentQuality`），查询不设固定 take。
 */

import { readFileSync } from "node:fs";

import { check } from "./_harness";

import { summarizeKindQuality } from "../src/lib/agent/metrics";

const rows = [
  // lint_audit：2 接受（1 被编辑）+ 2 拒绝（不准 2 次）
  { taskKind: "lint_audit", status: "accepted", editedAtReview: true, rejectReason: null },
  { taskKind: "lint_audit", status: "accepted", editedAtReview: false, rejectReason: null },
  { taskKind: "lint_audit", status: "rejected", editedAtReview: false, rejectReason: "inaccurate" },
  { taskKind: "lint_audit", status: "rejected", editedAtReview: false, rejectReason: "inaccurate" },
  // daily_brief：1 接受 + 1 拒绝（不需要）+ 1 待签收
  { taskKind: "daily_brief", status: "accepted", editedAtReview: false, rejectReason: null },
  { taskKind: "daily_brief", status: "rejected", editedAtReview: false, rejectReason: "unnecessary" },
  { taskKind: "daily_brief", status: "pending", editedAtReview: false, rejectReason: null },
  // 历史脏值 / 未知 kind
  { taskKind: "", status: "stale", editedAtReview: false, rejectReason: null },
];

const result = summarizeKindQuality(rows);

check(
  "按任务类型分组 + 签收率（不含 pending / stale）",
  (() => {
    const lint = result.find((row) => row.taskKind === "lint_audit");
    const brief = result.find((row) => row.taskKind === "daily_brief");
    return (
      result.length === 3 &&
      lint?.proposals === 4 &&
      lint.acceptanceRate === 50 &&
      brief?.proposals === 3 &&
      brief.pending === 1 &&
      brief.acceptanceRate === 50 &&
      // pending 不进分母：1 接受 / 1 拒绝 = 50%
      result.find((row) => row.taskKind === "unknown")?.stale === 1
    );
  })(),
);

check(
  "被编辑率（accepted 为分母；无 accepted 时为 null）",
  (() => {
    const lint = result.find((row) => row.taskKind === "lint_audit");
    const unknown = result.find((row) => row.taskKind === "unknown");
    return lint?.editedRate === 50 && unknown?.editedRate === null;
  })(),
);

check(
  "拒绝原因 Top：按次数降序、最多 2 条、带中文标签",
  (() => {
    const lint = result.find((row) => row.taskKind === "lint_audit");
    const brief = result.find((row) => row.taskKind === "daily_brief");
    return (
      lint?.topRejectReasons.length === 1 &&
      lint.topRejectReasons[0].reason === "inaccurate" &&
      lint.topRejectReasons[0].label === "内容不准" &&
      lint.topRejectReasons[0].count === 2 &&
      brief?.topRejectReasons[0].reason === "unnecessary"
    );
  })(),
);

check(
  "未知任务类型集中归并（不散成多条），结果按提案数降序",
  (() => {
    const unknownRows = summarizeKindQuality([
      { taskKind: "nope", status: "accepted", editedAtReview: false, rejectReason: null },
      { taskKind: "", status: "rejected", editedAtReview: false, rejectReason: "other" },
      { taskKind: "lint_audit", status: "accepted", editedAtReview: false, rejectReason: null },
      { taskKind: "lint_audit", status: "pending", editedAtReview: false, rejectReason: null },
    ]);
    const lintRow = unknownRows.find((row) => row.taskKind === "lint_audit");
    const unknownRow = unknownRows.find((row) => row.taskKind === "unknown");
    return (
      unknownRows.length === 2 &&
      lintRow?.proposals === 2 &&
      unknownRow?.proposals === 2 &&
      unknownRow.label === "未记录类型"
    );
  })(),
);

check(
  "空样本返回空数组（页面显示「还没有提案样本」）",
  summarizeKindQuality([]).length === 0,
);

check(
  "页面不自拼口径：质量区走 loadAgentQuality，读模型查询不设固定 take",
  (() => {
    const page = readFileSync("src/app/today/TasksWorkbench.tsx", "utf8");
    const quality = readFileSync("src/lib/agent/quality.ts", "utf8");
    return (
      page.includes("loadAgentQuality(ownerId)") &&
      page.includes("topRejectReasons") &&
      !page.includes("function summarizeKindQuality") &&
      quality.includes("summarizeKindQuality(") &&
      !quality.includes("take:") &&
      quality.includes("task: { select: { kind: true } }")
    );
  })(),
);
