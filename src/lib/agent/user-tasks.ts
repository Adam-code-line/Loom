import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { logEventOnce } from "@/lib/observability";

import type { TaskBudget, TaskScope } from "./types";

/**
 * 用户可写的任务模板（批 5 A8，对标 screenpipe 的 `pipe.md`「任务即文件」）。
 *
 * 形态：`$LOOM_DATA_DIR/agent-tasks/*.json`（默认 `<cwd>/data/agent-tasks`），一个文件
 * 一个模板 —— 名称、目标、作用域、预算上限、调度。文件属于用户，可以随导出带走。
 *
 * 三条红线（与内置任务同一套 Agent 约束，模板**不能**突破）：
 *   1. 模板派生的任务永远是 `kind=custom`：工具面固定为「只读 + 提案」，
 *      模板不开放工具定制——一旦可配工具，就等于给了自定义任务绕过工具面隔离的口子；
 *   2. 作用域在工具执行层强制（`buildAgentTools` 的读工具叠加 `scopeFilters`），
 *      不靠提示词自觉；
 *   3. 预算必须有上限（`USER_TASK_BUDGET_LIMITS` 钳制），超限由现有软预算优雅收尾。
 *
 * 纯解析 / 钳制函数与 fs 读取在同一文件：模板语义是一体的；verify 只 import 纯函数，
 * 不触发目录读取（`listUserTaskTemplates` 才碰磁盘）。
 */

/** 单次最多加载几个模板（防止一个坏目录把任务台刷满）。 */
export const MAX_USER_TASK_TEMPLATES = 20;

/** 预算钳制区间：模板只能在这个范围内收紧 / 放宽，不能无上限烧钱。 */
export const USER_TASK_BUDGET_LIMITS = {
  scanLimit: { min: 1, max: 50, fallback: 20 },
  maxSteps: { min: 3, max: 12, fallback: 10 },
  maxTokens: { min: 20_000, max: 120_000, fallback: 100_000 },
  maxContextTokens: { min: 8_000, max: 20_000, fallback: 20_000 },
  maxCompletionTokens: { min: 1_000, max: 6_000, fallback: 4_000 },
  timeoutMs: { min: 60_000, max: 600_000, fallback: 5 * 60_000 },
} as const;

/** 调度（只支持每日 / 每周；完整 cron 等真有需求再引入）。 */
export interface UserTaskSchedule {
  cadence: "daily" | "weekly";
  /** weekly 时的星期（0=周日），缺省周一。 */
  weekday?: number;
  /** 触发时刻 "HH:mm"（本地时区），缺省 08:00。 */
  at?: string;
}

export interface UserTaskTemplate {
  /** 稳定 id（文件名去掉 .json，或文件里显式声明）。 */
  id: string;
  label: string;
  goal: string;
  scope: TaskScope;
  /** 已钳制的预算上限（整份覆盖 custom 默认值）。 */
  budget: TaskBudget;
  schedule?: UserTaskSchedule;
}

export const USER_TASK_TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const HHMM_RE = /^(\d{1,2}):(\d{2})$/;

/** "HH:mm" 且时分在合法范围内（25:99 这类要报错，不能留到调度期才失效）。 */
function isValidHhMm(text: string): boolean {
  const m = HHMM_RE.exec(text);
  if (!m) return false;
  return Number(m[1]) <= 23 && Number(m[2]) <= 59;
}

const ScopeSchema = z
  .object({
    folderId: z.string().trim().min(1).max(64).optional(),
    tag: z.string().trim().min(1).max(40).optional(),
    docIds: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
    inboxOnly: z.boolean().optional(),
    sinceDays: z.number().int().min(1).max(365).optional(),
  })
  .strict();

const BudgetSchema = z
  .object({
    scanLimit: z.number().int().positive().optional(),
    maxSteps: z.number().int().positive().optional(),
    maxTokens: z.number().int().positive().optional(),
    maxContextTokens: z.number().int().positive().optional(),
    maxCompletionTokens: z.number().int().positive().optional(),
    timeoutMs: z.number().int().positive().optional(),
  })
  .strict();

const ScheduleSchema = z
  .object({
    cadence: z.enum(["daily", "weekly"]),
    weekday: z.number().int().min(0).max(6).optional(),
    at: z.string().trim().optional(),
  })
  .strict();

const TemplateSchema = z
  .object({
    id: z.string().trim().regex(USER_TASK_TEMPLATE_ID_RE).optional(),
    label: z.string().trim().min(1).max(40),
    goal: z.string().trim().min(1).max(2000),
    scope: ScopeSchema.optional(),
    budget: BudgetSchema.optional(),
    schedule: ScheduleSchema.optional(),
  })
  .strict();

export type UserTaskTemplateParse =
  | { ok: true; template: UserTaskTemplate }
  | { ok: false; reason: string };

/** 把模板里的部分预算钳到 `USER_TASK_BUDGET_LIMITS`（缺省用 fallback）。 */
export function clampUserTaskBudget(partial: Partial<TaskBudget> = {}): TaskBudget {
  const pick = (key: keyof typeof USER_TASK_BUDGET_LIMITS): number => {
    const rule = USER_TASK_BUDGET_LIMITS[key];
    const value = partial[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return rule.fallback;
    return Math.min(rule.max, Math.max(rule.min, Math.floor(value)));
  };
  return {
    scanLimit: pick("scanLimit"),
    maxSteps: pick("maxSteps"),
    maxTokens: pick("maxTokens"),
    maxContextTokens: pick("maxContextTokens"),
    maxCompletionTokens: pick("maxCompletionTokens"),
    timeoutMs: pick("timeoutMs"),
  };
}

/**
 * 校验并归一一个模板（纯函数；`fallbackId` = 文件名）。
 *
 * 严格模式（`.strict()`）：拼错的键直接报错，而不是静默忽略——模板是用户手写的，
 * 静默丢字段会让「我明明限制了目录」变成一次全库任务。
 */
export function parseUserTaskTemplate(
  raw: unknown,
  fallbackId?: string,
): UserTaskTemplateParse {
  const parsed = TemplateSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const at = first?.path.join(".") || "template";
    return { ok: false, reason: `${at}: ${first?.message ?? "格式不正确"}` };
  }
  const data = parsed.data;
  const id = data.id ?? fallbackId;
  if (!id || !USER_TASK_TEMPLATE_ID_RE.test(id)) {
    return { ok: false, reason: "id: 只能是 1–40 位小写字母 / 数字 / - / _" };
  }
  if (data.schedule?.at && !isValidHhMm(data.schedule.at)) {
    return { ok: false, reason: "schedule.at: 需要 HH:mm 形式" };
  }
  const template: UserTaskTemplate = {
    id,
    label: data.label,
    goal: data.goal,
    scope: { ...(data.scope ?? {}) },
    budget: clampUserTaskBudget(data.budget ?? {}),
    ...(data.schedule
      ? {
          schedule: {
            cadence: data.schedule.cadence,
            ...(data.schedule.cadence === "weekly"
              ? { weekday: data.schedule.weekday ?? 1 }
              : {}),
            at: data.schedule.at ?? "08:00",
          },
        }
      : {}),
  };
  return { ok: true, template };
}

/** 模板目录（与附件同一份数据根：`LOOM_DATA_DIR` 跨 release 共享）。 */
export function userTaskDir(env: Record<string, string | undefined> = process.env): string {
  const dataDir = env.LOOM_DATA_DIR?.trim();
  const base = dataDir ? path.resolve(dataDir) : path.join(process.cwd(), "data");
  return path.join(base, "agent-tasks");
}

/**
 * 读取模板目录（服务端）。坏文件跳过并留痕，绝不让一个文件把任务台打挂。
 *
 * id 重复时**先读到的生效**（按文件名排序），重复项留痕——否则同 id 两个模板
 * 派发哪一条完全靠目录顺序，排查时无从下手。
 */
export function listUserTaskTemplates(dir: string = userTaskDir()): UserTaskTemplate[] {
  let files: string[];
  try {
    files = readdirSync(dir)
      .filter((name) => name.toLowerCase().endsWith(".json"))
      .sort()
      .slice(0, MAX_USER_TASK_TEMPLATES);
  } catch {
    // 目录不存在 = 还没用自定义任务，正常路径。
    return [];
  }

  const out: UserTaskTemplate[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const fallbackId = file.replace(/\.json$/i, "");
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(path.join(dir, file), "utf8"));
    } catch (e) {
      logEventOnce(
        `user-task:${file}:json`,
        "agent.user_task",
        { outcome: "invalid", file, reason: (e as Error).message.slice(0, 120) },
        "warn",
      );
      continue;
    }
    const result = parseUserTaskTemplate(raw, fallbackId);
    if (!result.ok) {
      logEventOnce(
        `user-task:${file}:invalid`,
        "agent.user_task",
        { outcome: "invalid", file, reason: result.reason.slice(0, 120) },
        "warn",
      );
      continue;
    }
    if (seen.has(result.template.id)) {
      logEventOnce(
        `user-task:${file}:duplicate`,
        "agent.user_task",
        { outcome: "duplicate", file, id: result.template.id },
        "warn",
      );
      continue;
    }
    seen.add(result.template.id);
    out.push(result.template);
  }
  return out;
}

/** 按 id 取一个模板（找不到返回 null）。 */
export function findUserTaskTemplate(
  id: string,
  dir: string = userTaskDir(),
): UserTaskTemplate | null {
  return listUserTaskTemplates(dir).find((template) => template.id === id) ?? null;
}
