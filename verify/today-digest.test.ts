/**
 * 今日上下文纯派生回归（docs/04-知识区与Wiki/今日上下文重构方案.md §5）。
 *
 * 只测 `digest-pure`：状态优先级、动作排序与上限、总评来源与截断。
 * 读模型（`digest.ts`）涉及 DB，验收靠起服务看真实首屏。
 *
 * 跑法：pnpm verify -- today-digest
 */
import {
  buildActivityDays,
  buildFollowUpQuestions,
  buildTodayActions,
  buildTodayVerdict,
  resolveTodayState,
  TODAY_ACTION_LIMIT,
  TODAY_ACTIVITY_DAYS,
  TODAY_DAY_ITEM_LIMIT,
  TODAY_FOLLOW_UP_LIMIT,
  TODAY_VERDICT_MAX_CHARS,
  type TodayActionCounts,
  type TodayActivityEntry,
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

// ── 7 日微条 ───────────────────────────────────────────────────
const activityEntry = (
  id: string,
  createdAt: number,
  title = `条目 ${id}`,
): TodayActivityEntry => ({
  id,
  level: "doc",
  title,
  kindLabel: "新增文档",
  summary: "",
  createdAt,
});

check(
  `7 日微条：固定 ${TODAY_ACTIVITY_DAYS} 个桶，最右是今天，窗口外忽略`,
  (() => {
    const now = new Date(2026, 11, 26, 12, 0, 0);
    const at = (day: number, hour = 9) => new Date(2026, 11, day, hour, 0, 0).getTime();
    const days = buildActivityDays(
      [
        activityEntry("a", at(26)),
        activityEntry("b", at(26, 20)),
        activityEntry("c", at(25)),
        activityEntry("d", at(20)),
        activityEntry("e", at(18)),
      ],
      now,
    );
    return (
      days.length === TODAY_ACTIVITY_DAYS &&
      days[days.length - 1].label === "12-26" &&
      days[days.length - 1].key === "2026-12-26" &&
      days[days.length - 1].count === 2 &&
      days[days.length - 1].weekday === "六" &&
      days[days.length - 2].count === 1 &&
      days[0].label === "12-20" &&
      days[0].count === 1
    );
  })(),
);

check(
  "7 日微条：没有任何活动时每桶都是 0（不伪造高度）",
  buildActivityDays([], new Date(2026, 11, 26, 12, 0, 0)).every((day) => day.count === 0),
);

check(
  `7 日微条：每天最多列 ${TODAY_DAY_ITEM_LIMIT} 条摘要，但 count 仍是全量`,
  (() => {
    const now = new Date(2026, 11, 26, 12, 0, 0);
    const at = (minute: number) => new Date(2026, 11, 26, 9, minute, 0).getTime();
    const days = buildActivityDays(
      Array.from({ length: 5 }, (_, index) => activityEntry(`x${index}`, at(index))),
      now,
    );
    const today = days[days.length - 1];
    return (
      today.count === 5 &&
      today.items.length === TODAY_DAY_ITEM_LIMIT &&
      today.items[0].id === "x4"
    );
  })(),
);

check(
  "7 日微条：无标题的条目只计数、不进悬浮列表（避免空白行）",
  (() => {
    const now = new Date(2026, 11, 26, 12, 0, 0);
    const at = new Date(2026, 11, 26, 9, 0, 0).getTime();
    const days = buildActivityDays([activityEntry("blank", at, "  ")], now);
    const today = days[days.length - 1];
    return today.count === 1 && today.items.length === 0;
  })(),
);

// ── 接着问 ─────────────────────────────────────────────────────
check(
  "接着问：有更新与过期主题时取两条，且都来自今日信号",
  (() => {
    const questions = buildFollowUpQuestions({
      pendingProposals: 0,
      inboxDrafts: 0,
      staleTopics: 1,
      updatedInWindow: 3,
      pendingTopics: 0,
    });
    return (
      questions.length === TODAY_FOLLOW_UP_LIMIT &&
      questions.some((question) => question.includes("新结论")) &&
      questions.some((question) => question.includes("过时"))
    );
  })(),
);

check(
  "接着问：全空降级为兜底问题（首屏不留空区）",
  (() => {
    const questions = buildFollowUpQuestions({
      pendingProposals: 0,
      inboxDrafts: 0,
      staleTopics: 0,
      updatedInWindow: 0,
      pendingTopics: 0,
    });
    return questions.length === TODAY_FOLLOW_UP_LIMIT;
  })(),
);
