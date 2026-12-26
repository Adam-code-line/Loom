import { COLD_START_MIN_DOCS } from "@/lib/agent/brief-gate";
import { dayKeyOf } from "@/lib/wiki/updates-pure";

/**
 * 今日上下文的纯派生逻辑（docs/04-知识区与Wiki/今日上下文重构方案.md §5）。
 *
 * 只回答三个问题：**今天是什么状态 / 该做哪几件事 / 那句总评怎么说**。
 * 阈值与计数口径全部来自调用方（`agent/brief-gate` 的冷启动阈值、`wiki/load` 的
 * 真实 count、`index.stats`），这里不查库、不调模型——纯函数，verify 直测。
 */

/** 动作卡上限：首屏最多 3 张，多了折叠（§6.1 一屏一问）。 */
export const TODAY_ACTION_LIMIT = 3;

/** 总评字数上限：卡片里只放一句话。 */
export const TODAY_VERDICT_MAX_CHARS = 120;

/** 活动微条的窗口（天）：最左 = 6 天前，最右 = 今天。 */
export const TODAY_ACTIVITY_DAYS = 7;

/** 每天悬浮层里最多列几条（明细仍归「最近更新」面板）。 */
export const TODAY_DAY_ITEM_LIMIT = 3;

/** 接着问的建议条数上限。 */
export const TODAY_FOLLOW_UP_LIMIT = 2;

const DAY_MS = 24 * 60 * 60 * 1000;

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"] as const;

/** 微条里的一天要展示的更新条目（复用「最近更新」读模型的条目字段）。 */
export interface TodayActivityEntry {
  id: string;
  level: "index" | "topic" | "doc";
  title: string;
  kindLabel: string;
  summary: string;
  createdAt: number;
}

/** 悬浮层条目（去掉时间戳，日期由所在日桶给出）。 */
export type TodayActivityItem = Omit<TodayActivityEntry, "createdAt">;

/** 微条的一天：`label` / `weekday` 用于坐标与悬浮层，`items` 是最多 3 条的摘要。 */
export interface TodayActivityDay {
  /** `YYYY-MM-DD`：点击柱子去「最近更改」按这一天筛选。 */
  key: string;
  label: string;
  weekday: string;
  /** 当天更新处数（`items` 可能更少，调用方据此如实标注）。 */
  count: number;
  items: TodayActivityItem[];
}

/** 本地时区当日零点。 */
function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * 把更新条目聚成 7 个日桶（最左最早，最右是今天）。
 *
 * 每天保留最新 `TODAY_DAY_ITEM_LIMIT` 条用于悬浮层；`count` 仍是当天全量计数。
 * 窗口外的忽略；用 `Math.round` 抵消夏令时造成的毫秒偏差。
 */
export function buildActivityDays(
  entries: TodayActivityEntry[],
  now: Date,
  days: number = TODAY_ACTIVITY_DAYS,
): TodayActivityDay[] {
  const today = startOfLocalDay(now.getTime());
  const counts = new Array<number>(days).fill(0);
  const buckets: TodayActivityEntry[][] = Array.from({ length: days }, () => []);
  for (const entry of entries) {
    const index = Math.round((today - startOfLocalDay(entry.createdAt)) / DAY_MS);
    if (index < 0 || index >= days) continue;
    counts[index] += 1;
    buckets[index].push(entry);
  }
  return Array.from({ length: days }, (_, offset) => {
    const index = days - 1 - offset;
    const date = new Date(today - index * DAY_MS);
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return {
      key: dayKeyOf(date.getTime()),
      label: `${month}-${day}`,
      weekday: WEEKDAY_LABELS[date.getDay()],
      count: counts[index],
      items: buckets[index]
        .filter((entry) => entry.title.trim().length > 0)
        .sort((left, right) => right.createdAt - left.createdAt)
        .slice(0, TODAY_DAY_ITEM_LIMIT)
        .map((entry) => ({
          id: entry.id,
          level: entry.level,
          title: entry.title,
          kindLabel: entry.kindLabel,
          summary: entry.summary,
        })),
    };
  });
}

/** 今日状态（穷尽枚举，新增值编译报错）。 */
export type TodayState = "cold_start" | "quiet" | "ready" | "working";

/** 状态徽标文案（`Record<Union, …>` 穷尽）。 */
export const TODAY_STATE_BADGE: Record<TodayState, string> = {
  cold_start: "刚开始",
  quiet: "今天没有变化",
  ready: "今日速览",
  working: "生成中",
};

/** 可执行动作类型（穷尽枚举）。 */
export type TodayActionKind =
  | "pending_proposals"
  | "inbox_drafts"
  | "stale_topics"
  | "wiki_issues"
  | "pending_topics";

/** 动作优先级：上→下，命中即取（§5.2 动作区）。 */
export const TODAY_ACTION_ORDER: readonly TodayActionKind[] = [
  "pending_proposals",
  "inbox_drafts",
  "stale_topics",
  "wiki_issues",
  "pending_topics",
];

/** 动作计数输入：每一类都只是一个数字，不含正文。 */
export interface TodayActionCounts {
  pendingProposals: number;
  inboxDrafts: number;
  staleTopics: number;
  wikiIssues: number;
  pendingTopics: number;
}

/** 一张动作卡的数据（文案与跳转在组件层按 kind 映射）。 */
export interface TodayAction {
  kind: TodayActionKind;
  count: number;
}

/** 计数输入到动作类型的字段映射（`Record<Union, …>` 穷尽）。 */
const ACTION_COUNT_KEY: Record<TodayActionKind, keyof TodayActionCounts> = {
  pending_proposals: "pendingProposals",
  inbox_drafts: "inboxDrafts",
  stale_topics: "staleTopics",
  wiki_issues: "wikiIssues",
  pending_topics: "pendingTopics",
};

/**
 * 按优先级取前 N 个「有内容」的动作。
 *
 * `remainingKinds` 是被上限挡下的类别数——调用方据此诚实标注「还有 N 类待处理」，
 * 不能把 take 的结果当全集（§7.2-17）。
 */
export function buildTodayActions(
  counts: TodayActionCounts,
  limit: number = TODAY_ACTION_LIMIT,
): { actions: TodayAction[]; remainingKinds: number } {
  const ordered = TODAY_ACTION_ORDER.map((kind) => ({
    kind,
    count: counts[ACTION_COUNT_KEY[kind]],
  })).filter((action) => action.count > 0);
  return {
    actions: ordered.slice(0, limit),
    remainingKinds: Math.max(0, ordered.length - limit),
  };
}

/** 状态判定输入。 */
export interface TodayStateInput {
  /** 是否有在飞的 daily_brief 任务。 */
  inFlight: boolean;
  /** 正式文档数（来自 `index.stats.totalDocs`）。 */
  totalDocs: number;
  /** 窗口内的更新处数。 */
  updatedInWindow: number;
  pendingProposals: number;
  inboxDrafts: number;
}

/**
 * 状态判定（优先级上→下，命中即停）：
 * `working > cold_start > quiet > ready`。
 *
 * 冷启动先于「无变化」——新用户的库本来就没什么变化，
 * 用「今天没有变化」既没用也不友好（§5.1）。
 */
export function resolveTodayState(input: TodayStateInput): TodayState {
  if (input.inFlight) return "working";
  if (input.totalDocs < COLD_START_MIN_DOCS) return "cold_start";
  if (
    input.updatedInWindow === 0 &&
    input.pendingProposals === 0 &&
    input.inboxDrafts === 0
  ) {
    return "quiet";
  }
  return "ready";
}

/** 总评输入：优先用简报摘要，没有就用确定性模板。 */
export interface TodayVerdictInput {
  /** 简报文档的 summary / 首段（已转纯文本）；空则走模板。 */
  briefSummary?: string | null;
  pendingProposals: number;
  inboxDrafts: number;
  staleTopics: number;
  updatedInWindow: number;
}

/** 总评结果：`source` 用于徽标（AI 总评 / 今日速览）。 */
export interface TodayVerdict {
  text: string;
  source: "brief" | "template";
}

/**
 * 一句总评（§5.5）：`briefDoc.summary` → 简报首段截 120 字 → 确定性模板句。
 *
 * **不新增 schema、不在首屏再调一次模型**：总评是简报的副产品，没有简报也照样有卡片。
 */
export function buildTodayVerdict(input: TodayVerdictInput): TodayVerdict {
  const summary = truncateText(input.briefSummary ?? "", TODAY_VERDICT_MAX_CHARS);
  if (summary) return { text: summary, source: "brief" };

  const parts: string[] = [];
  if (input.pendingProposals > 0) parts.push(`${input.pendingProposals} 条提案待签收`);
  if (input.inboxDrafts > 0) parts.push(`${input.inboxDrafts} 份草稿待整理`);
  if (input.staleTopics > 0) parts.push(`${input.staleTopics} 个主题页已过期`);
  if (input.updatedInWindow > 0) parts.push(`${input.updatedInWindow} 处更新`);
  const head = parts.slice(0, 2).join("、");
  return {
    text: head ? `今天 ${head}。` : "今天没有新的变化。",
    source: "template",
  };
}

/** 接着问的输入：与动作卡同源，只用计数决定问什么。 */
export interface TodayFollowUpInput {
  pendingProposals: number;
  inboxDrafts: number;
  staleTopics: number;
  updatedInWindow: number;
  pendingTopics: number;
}

/**
 * 基于今日信号的两条建议提问（§5.2 第五层）。
 *
 * 只是把问题写出来，点击仍走 `/c/new?q=` 的既有首条发送通路——
 * 这里是纯函数，不建对话、不调模型（理念②：文档反哺对话）。
 */
export function buildFollowUpQuestions(
  input: TodayFollowUpInput,
  limit: number = TODAY_FOLLOW_UP_LIMIT,
): string[] {
  const candidates: string[] = [];
  if (input.updatedInWindow > 0) {
    candidates.push("把最近更新的文档串一下，有哪些新结论？");
  }
  if (input.staleTopics > 0) {
    candidates.push("哪些主题页的结论可能已经过时了？");
  }
  if (input.pendingProposals > 0) {
    candidates.push("待签收的提案里，先处理哪条最划算？");
  }
  if (input.inboxDrafts > 0) {
    candidates.push("收件箱里的草稿该怎么归类？");
  }
  if (input.pendingTopics > 0) {
    candidates.push("哪个标签簇适合先整理成主题页？");
  }
  if (candidates.length === 0) {
    candidates.push("这个知识库现在最缺什么？", "帮我回顾一下最近整理的主题。");
  }
  return candidates.slice(0, limit);
}

/** 压平空白 + 截断（超出补省略号）；空串返回空串。 */
function truncateText(text: string, max: number): string {
  const plain = text.replace(/\s+/g, " ").trim();
  if (!plain) return "";
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}
