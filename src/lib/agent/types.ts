import type { ToolExecContext } from "@/lib/extensions/types";

import {
  DEFAULT_BUDGETS,
  DEFAULT_GOALS,
  DEDUPE_KINDS,
  FINISH_TOOL,
  KIND_LABELS,
  TASK_KINDS,
  TOOLS_BY_KIND,
  type TaskKind,
  type TaskSchedule,
  SCHEDULED_KINDS,
  type ScheduledKind,
} from "./definitions";
import { LOW_RISK_PROPOSAL_KINDS, PROPOSAL_KIND_LABELS } from "./proposal-defs";

/**
 * 任务元数据（中文名 / 默认目标 / 默认预算 / 工具子集 / 在飞去重 / 定时 / 收尾工具名）
 * 统一由 definitions.ts 持有——这里是 re-export，兼容既有调用点，也让"新增 kind 只改一处"成立。
 */
export {
  DEFAULT_BUDGETS,
  DEFAULT_GOALS,
  DEDUPE_KINDS,
  FINISH_TOOL,
  KIND_LABELS,
  LOW_RISK_PROPOSAL_KINDS,
  PROPOSAL_KIND_LABELS,
  SCHEDULED_KINDS,
  TASK_KINDS,
  TOOLS_BY_KIND,
};
export type { ScheduledKind, TaskKind, TaskSchedule };

/**
 * Agent 任务的共享类型与纯函数（docs/05-对话与Agent/Agent编排方案.md §4/§5，A0）。
 *
 * 这个文件**不 import prisma / 不碰 IO**：预算解析、租约判定、scope 校验
 * 都是纯函数，verify 直测不拉数据库。DB 侧（queue / runner）只组合它们。
 */

/* ------------------------------ 枚 举 ------------------------------ */

export function isTaskKind(value: unknown): value is TaskKind {
  return typeof value === "string" && (TASK_KINDS as readonly string[]).includes(value);
}

/**
 * 已实现的 kind（分期验收，方案 §13）。
 * 当前全部 kind 均已实现；保留这个门是给未来的新 kind 用的——未实现的 kind
 * 允许建任务但 runner 会诚实失败（kind_not_implemented），不做"假装跑一下"的假完成。
 */
export const IMPLEMENTED_KINDS: readonly TaskKind[] = TASK_KINDS;

export function isImplementedKind(kind: TaskKind): boolean {
  return IMPLEMENTED_KINDS.includes(kind);
}

export const TASK_STATUSES = [
  "queued",
  "running",
  "awaiting_review",
  "done",
  "failed",
  "canceled",
  "expired",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export type TaskTrigger = "manual" | "schedule" | "signal";

/**
 * 任务来源入口（B4）：用来回答"哪个入口派的任务最容易被签收"。
 * trigger 描述"怎么触发"（手动/定时/信号），source 描述"从哪个界面发起"，
 * 两者互补：定时任务 trigger=schedule、source=schedule；对话派发 trigger=manual、source=chat。
 */
export const TASK_SOURCES = [
  "chat",
  "today",
  "tasks",
  "doc",
  "wiki",
  "schedule",
  "unknown",
] as const;
export type TaskSource = (typeof TASK_SOURCES)[number];

export function isTaskSource(value: unknown): value is TaskSource {
  return typeof value === "string" && (TASK_SOURCES as readonly string[]).includes(value);
}

export const TASK_SOURCE_LABELS: Record<TaskSource, string> = {
  chat: "对话",
  today: "今天页",
  tasks: "工作台",
  doc: "文档页",
  wiki: "知识库",
  schedule: "定时",
  unknown: "未标记",
};

export const PROPOSAL_KINDS = [
  "new_doc",
  "edit_doc",
  "merge",
  "tag_suggestions",
  "link_suggestions",
  "move",
  "wiki_structure",
] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export const PROPOSAL_STATUSES = [
  "pending",
  "accepted",
  "rejected",
  "stale",
  "superseded",
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** 结构化拒绝原因（B2）：固定几类，才能聚合出"拒绝原因 → 改提示词 / 改工具面"的闭环。 */
export const REJECT_REASONS = [
  "inaccurate",
  "too_broad",
  "already_done",
  "unnecessary",
  "other",
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export function isRejectReason(value: unknown): value is RejectReason {
  return typeof value === "string" && (REJECT_REASONS as readonly string[]).includes(value);
}

export const REJECT_REASON_LABELS: Record<RejectReason, string> = {
  inaccurate: "内容不准",
  too_broad: "范围过大",
  already_done: "已手动处理",
  unnecessary: "不需要",
  other: "其他",
};

/* ------------------------------ 作用域 ------------------------------ */

/**
 * 任务作用域（AgentTask.scope 的解析结果）。
 * 字段全部可选：空 scope = 默认范围（本人可见集 / 草稿区，按 kind 语义解释）。
 */
export interface TaskScope {
  folderId?: string;
  tag?: string;
  docIds?: string[];
  inboxOnly?: boolean;
  sinceDays?: number;
  /**
   * 素材指纹（只有 `wiki_compile` 用）：同 owner 在途编译若指纹相同，直接复用已有任务。
   *
   * 解决「不同标签、同一批文档」的重复编译（主题页重复编译防护方案 §4.2）：
   * tag 级去重便宜但漏判，指纹兜住；它**不参与取数过滤**（`scopeFilters` 不读），
   * 只是去重键，所以不写进 `SCOPE_FIELDS`（不让它出现在用户可填的作用域里）。
   */
  fingerprint?: string;
}

function stringOrUndefined(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

/** 安全解析 scope JSON：坏值一律丢弃（不抛错——scope 只是收窄，不是前提）。 */
export function parseTaskScope(raw: string | null | undefined): TaskScope {
  const obj = parseJsonObject(raw);
  const scope: TaskScope = {};
  const folderId = stringOrUndefined(obj.folderId);
  if (folderId) scope.folderId = folderId;
  const tag = stringOrUndefined(obj.tag);
  if (tag) scope.tag = tag;
  if (Array.isArray(obj.docIds)) {
    const ids = obj.docIds.filter((x): x is string => typeof x === "string" && x.length > 0);
    if (ids.length > 0) scope.docIds = ids.slice(0, 50);
  }
  if (obj.inboxOnly === true) scope.inboxOnly = true;
  if (typeof obj.sinceDays === "number" && Number.isFinite(obj.sinceDays) && obj.sinceDays > 0) {
    scope.sinceDays = Math.min(Math.floor(obj.sinceDays), 365);
  }
  const fingerprint = stringOrUndefined(obj.fingerprint);
  if (fingerprint) scope.fingerprint = fingerprint;
  return scope;
}

/* ------------------------------ 预 算 ------------------------------ */

/** 任务预算（AgentTask.budget 的解析结果）。超预算 → failed + reason，不静默截断。 */
export interface TaskBudget {
  /**
   * 预计算取数上限（扫描/展示的候选文档条数上限）。
   * 单一含义：不做"本任务最多触碰 N 篇文档"的运行时文档配额（那是软预算与
   * 全文读取账本的职责）；各 kind 的取值只影响预计算素材的截取范围。
   */
  scanLimit: number;
  maxSteps: number;
  /** 累计等效计费 token 软预算（billableTokens）。 */
  maxTokens: number;
  /** 单步输入上下文水位（触发裁剪 / 收尾）。 */
  maxContextTokens: number;
  /** 单步输出上限（透传 provider max_tokens）。 */
  maxCompletionTokens: number;
  timeoutMs: number;
}

/**
 * 解析并合并预算：任务行里的 JSON 覆盖默认值，非法值回退默认。
 * 上限不在这里钳——预算是服务端建任务时定的（A1 的 API 负责校验），
 * worker 只认最终值；写坏了 JSON 就用默认，绝不让任务因预算解析崩掉。
 */
export function parseBudget(raw: string | null | undefined, kind: TaskKind): TaskBudget {
  const base = DEFAULT_BUDGETS[kind] ?? DEFAULT_BUDGETS.custom;
  const obj = parseJsonObject(raw);
  const pick = (key: keyof TaskBudget): number => {
    const v = obj[key];
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : base[key];
  };
  // 历史行里存的是旧的 maxDocs 键：按取数上限同一含义读取，避免已有任务回退默认值。
  const legacyScanLimit = obj.maxDocs;
  const scanLimit =
    typeof legacyScanLimit === "number" && Number.isFinite(legacyScanLimit) && legacyScanLimit > 0
      ? Math.floor(legacyScanLimit)
      : pick("scanLimit");
  return {
    scanLimit,
    maxSteps: pick("maxSteps"),
    maxTokens: pick("maxTokens"),
    maxContextTokens: pick("maxContextTokens"),
    maxCompletionTokens: pick("maxCompletionTokens"),
    timeoutMs: pick("timeoutMs"),
  };
}

/* ------------------------------ 租 约 ------------------------------ */

/** 租约余量：任务超时之后，再等这么久才把"占着 running 的行"收回重排。 */
export const LEASE_MARGIN_MS = 2 * 60_000;

/** 最大尝试次数（含首次；B4）。瞬时故障失败后自动重排队一次，第二次失败即终态。 */
export const MAX_ATTEMPTS = 2;

/**
 * 是否值得自动重试（B4）：只对基础设施抖动（超时 / provider 报错）重试，
 * 任务内容类失败（预算耗尽、缺工具、空转）重跑也是同样结果，不重试。
 */
/* ------------------------------ 失败原因（批 3：结构化分类） ------------------------------ */

/**
 * 任务失败原因枚举（结构化，替换"自由字符串前缀约定"）。
 *
 * 落库的 `AgentTask.error` 仍是字符串（兼容历史行），但代码里统一用这里的枚举
 * 表达"为什么失败"；分类决定是否自动重试、以及任务台如何归因。
 */
export const AGENT_FAILURE_REASONS = [
  "timeout",
  "provider_error",
  "budget_tokens",
  "step_limit",
  "idle_no_tools",
  "model_no_tools",
  "model_missing",
  "provider_missing",
  "kind_not_implemented",
  "canceled_by_user",
  "lease_expired",
  "proposal_error",
  "missing_finish",
  "unknown",
] as const;
export type AgentFailureReason = (typeof AGENT_FAILURE_REASONS)[number];

/** 失败分类：transient 才自动重试一次；其余直接终态（内容类不该反复烧钱）。 */
export type FailureClass = "transient" | "budget" | "content" | "config";

export const FAILURE_CLASS: Record<AgentFailureReason, FailureClass> = {
  timeout: "transient",
  provider_error: "transient",
  budget_tokens: "budget",
  step_limit: "budget",
  idle_no_tools: "content",
  model_no_tools: "config",
  model_missing: "config",
  provider_missing: "config",
  kind_not_implemented: "config",
  canceled_by_user: "content",
  lease_expired: "transient",
  proposal_error: "content",
  missing_finish: "content",
  unknown: "content",
};

/** 把落库的自由字符串归一到枚举（`provider_error: …` / `proposal_error: …` 走前缀）。 */
export function normalizeFailureReason(reason: string): AgentFailureReason {
  if ((AGENT_FAILURE_REASONS as readonly string[]).includes(reason)) {
    return reason as AgentFailureReason;
  }
  if (reason.startsWith("provider_error")) return "provider_error";
  if (reason.startsWith("proposal_error")) return "proposal_error";
  return "unknown";
}

export function classifyFailure(reason: string): {
  reason: AgentFailureReason;
  class: FailureClass;
} {
  const normalized = normalizeFailureReason(reason);
  return { reason: normalized, class: FAILURE_CLASS[normalized] };
}

/**
 * 是否瞬时故障（自动重排队一次）。
 * 判定走 `classifyFailure`——不再用前缀字符串各自猜（批 3 起唯一口径）。
 */
export function isRetriableFailure(reason: string): boolean {
  return classifyFailure(reason).class === "transient";
}

/**
 * running 行的租约是否过期（worker 崩溃 / 被杀后回收的依据）。
 * startedAt 缺失视为过期（脏行收回，宁可重跑一次）。
 */
export function isLeaseExpired(
  startedAt: Date | null,
  budget: TaskBudget,
  now: number,
  marginMs: number = LEASE_MARGIN_MS,
): boolean {
  if (!startedAt) return true;
  return now - startedAt.getTime() > budget.timeoutMs + marginMs;
}

export type LeaseReclaimAction = "skip" | "requeue" | "fail";

/**
 * 租约回收判定（主流程审查 M5）：过期的 running 行该不该重排。
 *
 * `attempts` 在抢占时 +1，与 `failAgentTask` 同一口径：达到 `MAX_ATTEMPTS`
 * 就终态失败——否则必然超时的任务会被回收循环无限重排，每轮烧一次模型调用。
 */
export function decideLeaseReclaim(input: {
  leaseExpired: boolean;
  attempts: number;
  maxAttempts?: number;
}): LeaseReclaimAction {
  if (!input.leaseExpired) return "skip";
  return input.attempts >= (input.maxAttempts ?? MAX_ATTEMPTS) ? "fail" : "requeue";
}

/* ------------------------------ 复核收敛 ------------------------------ */

/** 待签收任务的复核保留期（天）：超过仍未处理，进入过期收敛。 */
export const REVIEW_TTL_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface StuckTaskInput {
  id: string;
  finishedAt: Date | null;
  pending: number;
  accepted: number;
  rejected: number;
}

export interface StuckTaskPlan {
  /** 提案都处理完、有人工动作 → 复核结束。 */
  doneIds: string[];
  /** 需要置 expired 的任务。 */
  expiredIds: string[];
  /** 需要把 pending 提案一并置 stale 的任务。 */
  expireProposalTaskIds: string[];
}

/**
 * 纯函数：给卡在 awaiting_review 的任务分派终态。
 *
 * - pending=0 且有人工动作（接受/拒绝）→ done（复核结束，不再打扰）；
 * - pending=0 但只剩失效/被取代 → expired；
 * - 仍有 pending 且 finishedAt 超过保留期 → 过期提案 + 任务 expired；
 * - 其余（仍在保留期内）原样等待，不在返回值里出现。
 */
export function classifyStuckTasks(
  rows: readonly StuckTaskInput[],
  now: number,
  ttlDays: number = REVIEW_TTL_DAYS,
): StuckTaskPlan {
  const cutoff = now - ttlDays * DAY_MS;
  const plan: StuckTaskPlan = { doneIds: [], expiredIds: [], expireProposalTaskIds: [] };
  for (const row of rows) {
    if (row.pending === 0) {
      if (row.accepted + row.rejected > 0) plan.doneIds.push(row.id);
      else plan.expiredIds.push(row.id);
      continue;
    }
    if (!row.finishedAt || row.finishedAt.getTime() < cutoff) {
      plan.expiredIds.push(row.id);
      plan.expireProposalTaskIds.push(row.id);
    }
  }
  return plan;
}

/* ------------------------------ 输出 ------------------------------ */

export interface TaskStats {
  steps: number;
  /** 兼容字段 = billableTokens（编译每日上限等旧消费端读它）。 */
  tokens: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  billableTokens: number;
  ms: number;
}

/** AgentTask.output 的结构（JSON 列）。 */
export interface TaskOutput {
  summary?: string;
  proposals?: number;
  stats?: TaskStats;
  /** 固定报告自动入库后的文档 id（体检报告 / 今日上下文），任务产出链接的唯一来源。 */
  deliverableDocId?: string;
  /** 非空 = 任务按「部分完成」软着陆（预算 / 超时 / 上游失败等），值为触发原因。 */
  partialReason?: string;
}

/* ------------------------------ 工具 ------------------------------ */

/**
 * 提案 kind 的中文名（任务台 / 文档页提案条共用；纯常量，客户端可 import）。 */
// PROPOSAL_KIND_LABELS / LOW_RISK_PROPOSAL_KINDS 由 proposal-defs 的
// PROPOSAL_DEFS 派生（见文件顶部 re-export）。

/**
 * 低风险提案（支持批量接受与铃铛一键，提案简化方案 §4.1）：
 * 标签 / 移动 / 相关主题。正文类（new_doc / edit_doc / merge）与 wiki_structure
 * 必须逐条预览，不进此名单。
 */
/* ------------------------------ 上下文 ------------------------------ */

/**
 * Agent 工具的执行上下文：在聊天工具的 ToolExecContext 之上补任务身份。
 * 归属只来自服务端（建任务时绑定），工具一律不接受模型自报的身份。
 */
export interface AgentToolContext extends ToolExecContext {
  taskId: string;
  taskKind: TaskKind;
}

/** 从已解析的 output 取自动入库报告文档 id（工作台 / 详情 / 状态接口共用同一口径）。 */
export function outputDeliverableDocId(output: Record<string, unknown>): string | null {
  const value = output.deliverableDocId;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** 从已解析的 output 取「部分完成」原因（工作台 / 详情 / 状态接口共用同一口径）。 */
export function outputPartialReason(output: Record<string, unknown>): string | null {
  const value = output.partialReason;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** 把坏 JSON 解析成"空对象"（JSON 列共用的防御性读法）。 */
export function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
