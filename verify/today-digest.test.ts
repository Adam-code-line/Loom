/**
 * 今日上下文纯派生回归（docs/04-知识区与Wiki/今日上下文重构方案.md §5）。
 *
 * 只测 `digest-pure`：状态优先级、动作排序与上限、总评来源与截断。
 * 读模型（`digest.ts`）涉及 DB，验收靠起服务看真实首屏。
 *
 * 跑法：pnpm verify -- today-digest
 */
import {
  buildTodayActions,
  buildTodayVerdict,
  resolveTodayState,
  TODAY_ACTION_LIMIT,
  TODAY_VERDICT_MAX_CHARS,
  type TodayActionCounts,
} from "../src/lib/today/digest-pure";

import { check } from "./_harness";

const noCounts: TodayActionCounts = {
  pendingProposals: 0,
  inboxDrafts: 0,
  staleTopics: 0,
  wikiIssues: 0,
  pendingTopics: 0,
};

const readyState = {
  inFlight: false,
  totalDocs: 10,
  updatedInWindow: 3,
  pendingProposals: 0,
  inboxDrafts: 0,
};

// ── 状态机 ─────────────────────────────────────────────────────
check(
  "在飞任务优先：working 压过其余一切",
  resolveTodayState({
    inFlight: true,
    totalDocs: 0,
    updatedInWindow: 0,
    pendingProposals: 5,
    inboxDrafts: 5,
  }) === "working",
);

check(
  "空库（正式文档 < 3）→ cold_start",
  resolveTodayState({ ...readyState, totalDocs: 2, updatedInWindow: 0 }) === "cold_start",
);

check(
  "冷启动优先于 quiet：空库且无变化也是 cold_start",
  resolveTodayState({
    inFlight: false,
    totalDocs: 0,
    updatedInWindow: 0,
    pendingProposals: 0,
    inboxDrafts: 0,
  }) === "cold_start",
);

check(
  "库已建起来但窗口内无更新、无待签收、无草稿 → quiet",
  resolveTodayState({
    ...readyState,
    updatedInWindow: 0,
    pendingProposals: 0,
    inboxDrafts: 0,
  }) === "quiet",
);

check(
  "有更新 → ready",
  resolveTodayState({ ...readyState, updatedInWindow: 1 }) === "ready",
);

check(
  "无更新但有待签收 → 不是 quiet（ready）",
  resolveTodayState({ ...readyState, updatedInWindow: 0, pendingProposals: 1 }) === "ready",
);

check(
  "无更新但有收件箱草稿 → 不是 quiet（ready）",
  resolveTodayState({ ...readyState, updatedInWindow: 0, inboxDrafts: 1 }) === "ready",
);

// ── 动作排序与上限 ─────────────────────────────────────────────
check(
  "动作按优先级排序：待签收 > 收件箱 > 过期主题 > 体检 > 待生成",
  (() => {
    const { actions } = buildTodayActions({
      pendingProposals: 1,
      inboxDrafts: 1,
      staleTopics: 1,
      wikiIssues: 1,
      pendingTopics: 1,
    });
    return (
      actions.map((action) => action.kind).join(",") ===
      "pending_proposals,inbox_drafts,stale_topics"
    );
  })(),
);

check(
  "只取有内容（count > 0）的动作",
  (() => {
    const { actions } = buildTodayActions({ ...noCounts, staleTopics: 2 });
    return actions.length === 1 && actions[0]?.kind === "stale_topics" && actions[0]?.count === 2;
  })(),
);

check(
  "超过上限的类别数计入 remainingKinds（不把 take 当全集）",
  (() => {
    const { actions, remainingKinds } = buildTodayActions({
      pendingProposals: 1,
      inboxDrafts: 1,
      staleTopics: 1,
      wikiIssues: 1,
      pendingTopics: 0,
    });
    return actions.length === TODAY_ACTION_LIMIT && remainingKinds === 1;
  })(),
);

check(
  "没有任何动作时返回空列表与 0 余量",
  (() => {
    const { actions, remainingKinds } = buildTodayActions(noCounts);
    return actions.length === 0 && remainingKinds === 0;
  })(),
);

// ── 总评 ───────────────────────────────────────────────────────
check(
  "有简报摘要 → 用摘要（source = brief）",
  (() => {
    const verdict = buildTodayVerdict({
      ...noCounts,
      briefSummary: "今天整理了 3 个主题，会议与排期两页需要更新。",
      updatedInWindow: 3,
    });
    return verdict.source === "brief" && verdict.text.startsWith("今天整理了 3 个主题");
  })(),
);

check(
  "没有摘要 → 确定性模板句（source = template）",
  (() => {
    const verdict = buildTodayVerdict({
      pendingProposals: 3,
      inboxDrafts: 2,
      staleTopics: 0,
      updatedInWindow: 4,
    });
    return verdict.source === "template" && verdict.text === "今天 3 条提案待签收、2 份草稿待整理。";
  })(),
);

check(
  "什么都没有 → 模板句退化为「今天没有新的变化」",
  buildTodayVerdict({ ...noCounts, updatedInWindow: 0 }).text === "今天没有新的变化。",
);

check(
  `摘要超过 ${TODAY_VERDICT_MAX_CHARS} 字要截断并补省略号`,
  (() => {
    const long = "变".repeat(TODAY_VERDICT_MAX_CHARS + 30);
    const verdict = buildTodayVerdict({ ...noCounts, briefSummary: long, updatedInWindow: 0 });
    return (
      verdict.text.length === TODAY_VERDICT_MAX_CHARS + 1 && verdict.text.endsWith("…")
    );
  })(),
);

check(
  "空白摘要视同没有摘要（不产出空总评）",
  buildTodayVerdict({ ...noCounts, briefSummary: "   \n  ", updatedInWindow: 2 }).source ===
    "template",
);
