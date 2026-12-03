import type { ToolExecContext } from "@/lib/extensions/types";

/**
 * Agent 任务的共享类型与纯函数（docs/Agent编排方案.md §4/§5，A0）。
 *
 * 这个文件**不 import prisma / 不碰 IO**：预算解析、租约判定、scope 校验
 * 都是纯函数，verify 直测不拉数据库。DB 侧（queue / runner）只组合它们。
 */

/* ------------------------------ 枚 举 ------------------------------ */

export const TASK_KINDS = [
  "inbox_triage",
  "lint_audit",
  "daily_brief",
  "wiki_compile",
  "custom",
] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export function isTaskKind(value: unknown): value is TaskKind {
  return typeof value === "string" && (TASK_KINDS as readonly string[]).includes(value);
}

/**
 * 已实现的 kind（分期验收，方案 §13）。
 * A4 起五个 kind 全部实现；保留这个门是给未来的新 kind 用的——
 * 未实现的 kind 允许建任务但 runner 会诚实失败（kind_not_implemented），
 * 不做"假装跑一下"的假完成。
 */
export const IMPLEMENTED_KINDS: readonly TaskKind[] = [
  "custom",
  "inbox_triage",
  "lint_audit",
  "daily_brief",
  "wiki_compile",
];

export function isImplementedKind(kind: TaskKind): boolean {
  return IMPLEMENTED_KINDS.includes(kind);
}

/** kind 的中文名（任务台 / 提示词共用；纯常量，客户端可 import）。 */
export const KIND_LABELS: Record<TaskKind, string> = {
  inbox_triage: "收件箱整理",
  lint_audit: "文档体检",
  daily_brief: "每日简报",
  wiki_compile: "主题页编译",
  custom: "自定义任务",
};

/** 模板卡的默认目标（任务台只传 kind 时用它；custom 必须自定义目标）。 */
export const DEFAULT_GOALS: Partial<Record<TaskKind, string>> = {
  inbox_triage:
    "整理我的收件箱草稿：为每篇建议标签与目录，必要时提出归并；跨篇重复只在总结里提示，不要自动合并。",
  lint_audit:
    "体检我的知识库：按服务端给出的问题清单写一份体检报告，并为高置信问题提出修复提案（标签/目录/正文/双链）。",
  daily_brief:
    "生成今天的《今日上下文》：按服务端给出的素材整理最近值得关注的变更、待决问题与建议动作，编不出内容就如实说明。",
  wiki_compile:
    "把我知识库里同主题的文档编译成主题页：素材已给出候选主题簇，优先做文档数最多的——已有主题页的并入，没有的新建；每条结论标注来源文档，预算内做不完就如实标部分完成。",
};

export const TASK_STATUSES = [
  "queued",
  "running",
  "awaiting_review",
  "done",
  "failed",
  "canceled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export type TaskTrigger = "manual" | "schedule" | "signal";

export const PROPOSAL_KINDS = [
  "new_doc",
  "edit_doc",
  "tag_suggestions",
  "link_suggestions",
  "move",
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
  return scope;
}

/* ------------------------------ 预 算 ------------------------------ */

/** 任务预算（AgentTask.budget 的解析结果）。超预算 → failed + reason，不静默截断。 */
export interface TaskBudget {
  maxDocs: number;
  maxSteps: number;
  maxTokens: number;
  timeoutMs: number;
}

/** 每 kind 的默认预算（方案 §9-4 的表，改这里就是改全局口径）。 */
export const DEFAULT_BUDGETS: Record<TaskKind, TaskBudget> = {
  inbox_triage: { maxDocs: 20, maxSteps: 10, maxTokens: 80_000, timeoutMs: 5 * 60_000 },
  lint_audit: { maxDocs: 200, maxSteps: 12, maxTokens: 60_000, timeoutMs: 5 * 60_000 },
  daily_brief: { maxDocs: 30, maxSteps: 12, maxTokens: 80_000, timeoutMs: 8 * 60_000 },
  wiki_compile: { maxDocs: 20, maxSteps: 24, maxTokens: 150_000, timeoutMs: 15 * 60_000 },
  custom: { maxDocs: 20, maxSteps: 10, maxTokens: 60_000, timeoutMs: 5 * 60_000 },
};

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
  return {
    maxDocs: pick("maxDocs"),
    maxSteps: pick("maxSteps"),
    maxTokens: pick("maxTokens"),
    timeoutMs: pick("timeoutMs"),
  };
}

/* ------------------------------ 租 约 ------------------------------ */

/** 租约余量：任务超时之后，再等这么久才把"占着 running 的行"收回重排。 */
export const LEASE_MARGIN_MS = 2 * 60_000;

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

/* ------------------------------ 输出 ------------------------------ */

export interface TaskStats {
  steps: number;
  tokens: number;
  ms: number;
}

/** AgentTask.output 的结构（JSON 列）。 */
export interface TaskOutput {
  summary?: string;
  proposals?: number;
  stats?: TaskStats;
}

/* ------------------------------ 工具 ------------------------------ */

/**
 * 每 kind 允许的工具名（工具子集隔离，方案 §六：简报任务拿不到 propose_edit）。
 * 未实现的 kind 没有条目——runner 在入口就拒绝。
 */
export const TOOLS_BY_KIND: Partial<Record<TaskKind, readonly string[]>> = {
  custom: ["list_docs", "read_doc", "finish_task"],
  inbox_triage: [
    "list_docs",
    "read_doc",
    "propose_new_doc",
    "propose_tags",
    "propose_move",
    "finish_task",
  ],
  // 体检是"开药"任务：拿到 propose_links；propose_edit 的另一个持有者是 wiki_compile（方案 §六）。
  lint_audit: [
    "list_docs",
    "read_doc",
    "propose_new_doc",
    "propose_tags",
    "propose_move",
    "propose_links",
    "propose_edit",
    "finish_task",
  ],
  // 简报只写"今天的上下文"这一篇新文档，不改任何已有文档（方案 §6.3）。
  daily_brief: ["list_docs", "read_doc", "propose_new_doc", "finish_task"],
  // 主题页编译（A4）：聚类/大纲在预计算里做完，模型读文档、写主题页——
  // 已有主题页时用 propose_edit 并入（保留人工结论），否则 propose_new_doc 新建。
  wiki_compile: ["list_docs", "read_doc", "propose_new_doc", "propose_edit", "finish_task"],
};

/** 提案 kind 的中文名（任务台 / 文档页提案条共用；纯常量，客户端可 import）。 */
export const PROPOSAL_KIND_LABELS: Record<ProposalKind, string> = {
  new_doc: "新建文档",
  edit_doc: "编辑建议",
  tag_suggestions: "标签建议",
  link_suggestions: "相关主题",
  move: "移动目录",
};

/** 低风险提案（支持批量接受，方案 §7.2：new_doc / edit_doc 必须逐条预览）。 */
export const LOW_RISK_PROPOSAL_KINDS: readonly ProposalKind[] = [
  "tag_suggestions",
  "move",
];

/** 收尾工具名：所有 kind 都必须有（没有它的任务不算完成）。 */
export const FINISH_TOOL = "finish_task";

/* ------------------------------ 上下文 ------------------------------ */

/**
 * Agent 工具的执行上下文：在聊天工具的 ToolExecContext 之上补任务身份。
 * 归属只来自服务端（建任务时绑定），工具一律不接受模型自报的身份。
 */
export interface AgentToolContext extends ToolExecContext {
  taskId: string;
  taskKind: TaskKind;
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
