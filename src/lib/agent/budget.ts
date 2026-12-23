import type { TaskBudget, TaskStats } from "./types";

/**
 * Agent 任务预算与计费口径（docs/05-对话与Agent/Agent任务预算与上下文治理方案.md）。
 *
 * 纯函数模块：不 import prisma / 不碰 IO，verify 直测。
 * 三个概念分开：
 *   - maxSteps：循环护栏（确定性硬停止）；
 *   - maxContextTokens：单步输入水位（触发裁剪 / 收尾）；
 *   - maxTokens：累计等效计费 token 软预算（billableTokens）。
 */

/** 缓存命中输入的默认折算权重（拍板 §八-1；P3 按实测再调）。 */
export const DEFAULT_CACHE_WEIGHT = 0.25;

/** 按 provider 覆盖的缓存权重（预留分供应商配置；缺省走 DEFAULT_CACHE_WEIGHT）。 */
export const CACHE_WEIGHT_BY_PROVIDER: Readonly<Record<string, number>> = {};

export function cacheWeightFor(providerId: string | undefined): number {
  if (providerId && Object.prototype.hasOwnProperty.call(CACHE_WEIGHT_BY_PROVIDER, providerId)) {
    const w = CACHE_WEIGHT_BY_PROVIDER[providerId];
    if (Number.isFinite(w) && w >= 0) return w;
  }
  return DEFAULT_CACHE_WEIGHT;
}

/** 空统计（runner 起点；旧任务行缺字段用 Partial 读，见消费者）。 */
export function emptyTaskStats(): TaskStats {
  return {
    steps: 0,
    tokens: 0,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    billableTokens: 0,
    ms: 0,
  };
}

/**
 * 轻量字符估算（拍板 §八-2）：中文/全角约 1 字 ≈ 1 token，其余约 4 字符 ≈ 1 token。
 * 只用于触发裁剪与水位预判，**计费以 provider usage 为准**，不引入分词库。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let wide = 0;
  let narrow = 0;
  for (const ch of text) {
    wide += ch.codePointAt(0)! >= 0x2e80 ? 1 : 0;
    narrow += ch.codePointAt(0)! >= 0x2e80 ? 0 : 1;
  }
  return wide + Math.ceil(narrow / 4);
}

export interface UsageLike {
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
}

function nonNegativeInt(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

/**
 * 等效计费 token：billable = (input - cached) + cached * weight + output。
 * cachedTokens 超过 inputTokens 时按 input 截断（脏数据不许把计费算成负数）。
 */
export function billableTokens(
  usage: UsageLike,
  cacheWeight: number = DEFAULT_CACHE_WEIGHT,
): number {
  const input = nonNegativeInt(usage.inputTokens);
  const cached = Math.min(input, nonNegativeInt(usage.cachedTokens));
  const output = nonNegativeInt(usage.outputTokens);
  const weight = Number.isFinite(cacheWeight) && cacheWeight >= 0 ? cacheWeight : DEFAULT_CACHE_WEIGHT;
  return Math.round(input - cached + cached * weight + output);
}

/** 把一步的 usage 累加进任务统计（tokens 兼容字段 = billableTokens）。 */
export function applyStepUsage(
  stats: TaskStats,
  usage: UsageLike,
  cacheWeight: number = DEFAULT_CACHE_WEIGHT,
): number {
  const stepBillable = billableTokens(usage, cacheWeight);
  stats.inputTokens += nonNegativeInt(usage.inputTokens);
  stats.cachedTokens += Math.min(
    nonNegativeInt(usage.inputTokens),
    nonNegativeInt(usage.cachedTokens),
  );
  stats.outputTokens += nonNegativeInt(usage.outputTokens);
  stats.billableTokens += stepBillable;
  stats.tokens = stats.billableTokens;
  return stepBillable;
}

/* ------------------------------ 水位 ------------------------------ */

/** ok = 正常；warn = 提醒收尾；wrapup = 强制收尾；exhausted = 不再发起普通步。 */
export type BudgetLevel = "ok" | "warn" | "wrapup" | "exhausted";

export const BUDGET_WARN_RATIO = 0.7;
export const BUDGET_WRAPUP_RATIO = 0.85;
export const BUDGET_EXHAUSTED_RATIO = 0.95;
/** 收尾预留：进入 wrap-up 前预留一次收尾调用（max(2k, 5% 预算)，不超过预算一半）。 */
export const WRAPUP_RESERVE_MIN_TOKENS = 2_000;
export const WRAPUP_RESERVE_RATIO = 0.05;

export interface BudgetState {
  level: BudgetLevel;
  /** 已用额度占预算比值（0–1+，保留原值便于事件观测）。 */
  ratio: number;
  used: number;
  remaining: number;
  /** 收尾预留额度（tokens）。 */
  reserve: number;
}

export function wrapUpReserve(maxTokens: number): number {
  const budget = nonNegativeInt(maxTokens);
  return Math.min(
    Math.floor(budget * 0.5),
    Math.max(WRAPUP_RESERVE_MIN_TOKENS, Math.ceil(budget * WRAPUP_RESERVE_RATIO)),
  );
}

/**
 * 预算水位判定（纯函数）：每次调用模型**之前**用，超限越早越软。
 *   - ratio ≥ 95% 或剩余不足收尾预留 → exhausted；
 *   - ratio ≥ 85% → wrapup；
 *   - ratio ≥ 70% → warn；
 *   - 其余 → ok。
 */
export function computeBudgetState(
  stats: Pick<TaskStats, "billableTokens" | "tokens"> | { billableTokens?: number; tokens?: number },
  budget: Pick<TaskBudget, "maxTokens">,
): BudgetState {
  const max = nonNegativeInt(budget.maxTokens);
  const raw = stats.billableTokens ?? stats.tokens ?? 0;
  const used = nonNegativeInt(raw);
  const remaining = Math.max(0, max - used);
  const ratio = max > 0 ? used / max : 1;
  const reserve = wrapUpReserve(max);
  let level: BudgetLevel = "ok";
  if (max <= 0 || ratio >= BUDGET_EXHAUSTED_RATIO || remaining <= reserve) {
    level = "exhausted";
  } else if (ratio >= BUDGET_WRAPUP_RATIO) {
    level = "wrapup";
  } else if (ratio >= BUDGET_WARN_RATIO) {
    level = "warn";
  }
  return { level, ratio, used, remaining, reserve };
}

/**
 * 预算水位提示文案（注入到最后一条 user 消息，**不改 system**——保前缀缓存，
 * 方案 §4.6）。只给剩余额与收尾要求，不暴露内部实现。
 */
export function buildBudgetNotice(level: "warn" | "wrapup", state: BudgetState): string {
  const pct = Math.min(100, Math.round(state.ratio * 100));
  if (level === "wrapup") {
    return (
      `【预算收尾】已用约 ${pct}% 预算（剩余约 ${state.remaining} token）。` +
      "进入收尾阶段：禁止再调用 read_doc mode=full，请立刻把已有结论落成报告或提案，并调用 finish_task。"
    );
  }
  return (
    `【预算提醒】已用约 ${pct}% 预算（剩余约 ${state.remaining} token）。` +
    "请尽快收尾：优先完成主产出，避免继续读全文或扩大范围。"
  );
}
