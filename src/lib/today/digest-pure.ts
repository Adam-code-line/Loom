import { COLD_START_MIN_DOCS } from "@/lib/agent/brief-gate";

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

/** 压平空白 + 截断（超出补省略号）；空串返回空串。 */
function truncateText(text: string, max: number): string {
  const plain = text.replace(/\s+/g, " ").trim();
  if (!plain) return "";
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}
