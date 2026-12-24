import { prisma } from "@/lib/db";
import { resolveAppearanceCss } from "@/lib/theme/tokens";

import {
  DEFAULT_WRITING_PREFS,
  parseWritingPrefs,
  type AgentWritingPrefs,
} from "./agent-writing";

/**
 * 用户偏好的服务端读写层（块个性化定制方案 §12.5）。
 *
 * 一张 `UserPref` 表多个用途，scope 区分：
 *   - "appearance"：主题覆写（品牌色板等，期③的落点）；
 *   - "block:<kind>"：块偏好（对应方案 §3 的 BlockPrefs.kinds[kind]）；
 *   - "agent"：Agent 自动化偏好（P3-1：每周自动体检开关，默认关）；
 *   - "notifications"：通知中心已见游标（`tasksSeenAt`，铃铛上次打开的时间点）。
 *
 * 约定：
 *   - **source of truth 在这张表**；客户端 zustand store（`./store.ts`）
 *     只是渲染合并需要的快照，规矩见方案 §12.4；
 *   - 写路径 last-write-wins + version 自增（低频小数据，不上乐观锁，
 *     方案 §8 拍板；version 供将来导入导出与并发诊断）；
 *   - scope 校验白名单化：appearance 固定 + block: 前缀 + kind 字符集
 *     （kind 名来自 builtin-blocks：markdown/chart/canvas/table/form/
 *     component/scene3d 全部落在这个集合里）。
 */

/** scope 语法：appearance、agent、notifications 或 block:<kind>。 */
export function isValidPrefScope(scope: string): boolean {
  return (
    scope === "appearance" ||
    scope === "agent" ||
    scope === "notifications" ||
    /^block:[a-z0-9_-]+$/.test(scope)
  );
}

export interface PrefRow {
  scope: string;
  json: string;
  version: number;
}

/** 该用户全部偏好（登录后 hydrate 用，一次拿齐）。 */
export async function getUserPrefs(userId: string): Promise<PrefRow[]> {
  return prisma.userPref.findMany({
    where: { userId },
    select: { scope: true, json: true, version: true },
  });
}

/**
 * upsert 一条偏好（整份覆盖 scope 的 json——调用方传合并后的完整偏好体，
 * 不在这里做字段级合并：合并语义（fill-missing 等）是调用方的职责）。
 */
export async function upsertUserPref(userId: string, scope: string, json: string): Promise<PrefRow> {
  if (!isValidPrefScope(scope)) throw new Error(`非法偏好 scope: ${scope}`);
  return prisma.userPref.upsert({
    where: { userId_scope: { userId, scope } },
    update: { json, version: { increment: 1 } },
    create: { userId, scope, json },
    select: { scope: true, json: true, version: true },
  });
}

/** 清除一条偏好（偏好管理界面"清除"的落点）。 */
export async function deleteUserPref(userId: string, scope: string): Promise<void> {
  await prisma.userPref.deleteMany({ where: { userId, scope } });
}

/**
 * 读出用户的色板并编译成覆写 CSS（root layout SSR 注入用——在首次绘制
 * 之前就带上用户色板，避免"先默认蓝再跳色"的闪变；客户端 AppearanceSync
 * 只负责切换时的实时换装，两者共用 resolveAppearanceCss 同一口径）。
 * 匿名（userId = null）/ 无偏好 / 坏 json / 未知色板 → 站点默认色板（玄墨）
 * 的覆写 CSS；显式选恒等色板（赭金）→ null（不注入，走默认表）。
 */
export async function getAppearanceCssFor(userId: string | null): Promise<string | null> {
  if (!userId) return resolveAppearanceCss(undefined);
  const row = await prisma.userPref.findUnique({
    where: { userId_scope: { userId, scope: "appearance" } },
    select: { json: true },
  });
  if (!row) return resolveAppearanceCss(undefined);
  try {
    const v = JSON.parse(row.json) as { palette?: unknown };
    return resolveAppearanceCss(v.palette);
  } catch {
    return resolveAppearanceCss(undefined);
  }
}

/* ── Agent 自动化偏好（P3-1）───────────────────────────────────── */

export const AGENT_PREF_SCOPE = "agent";

/**
 * 主题页自动整理档位（主题页编译一致性方案 §5.6）：
 *   - off：只记事件，不做任何提示；
 *   - suggest（只提示）：派生「待并入」，不建任务；
 *   - propose（自动整理）：L0 判定为「并入」类时按标签合并入队，到点建
 *     wiki_compile，产物仍是待签收提案（正文变更永远要人工签收）。
 *
 * 默认 propose（产品拍板）。新建主题页不自动——只在 UI「生成主题」处手动下发。
 * 本档位是自动整理的总开关，**不受** `LOOM_AGENT_AUTO` 约束（后者只管定时体检 / 简报）。
 */
export type CompileAutomation = "off" | "suggest" | "propose";

export interface AgentPrefs {
  /** 每周自动体检（只产报告与提案，不自动改文档）。默认关。 */
  autoLintWeekly: boolean;
  /** 自动编译档位（见 CompileAutomation）。 */
  autoCompile: CompileAutomation;
  /**
   * 低风险元数据自动生效（提案简化方案 §3，L0）：标签追加与移动目录由回复
   * 任务的工具调用直接落库（可逆、不碰正文），不再产待签收提案。
   * 默认开；关掉后一切回到提案模式。
   */
  autoApplyLowRisk: boolean;
  /**
   * 简报 / 体检报告自动入库（提案简化方案 §4.5 / 拍板 4）：内置任务
   * daily_brief / lint_audit 的固定报告（docKind = brief / analysis）直接落成
   * 正式文档，不再占待签收。默认开；关掉后回到 new_doc 提案模式。
   * 修复提案（标签 / 移动 / 链接 / 编辑）不受影响。
   */
  autoFileReports: boolean;
  /**
   * 产出偏好（批 4-B）：简报长度 / 语气 / 标签语言 / 是否建议移动。
   * 只影响提示词，不影响任务是否执行。
   */
  writing: AgentWritingPrefs;
}

export function isCompileAutomation(value: unknown): value is CompileAutomation {
  return value === "off" || value === "suggest" || value === "propose";
}

/** 坏 json / 旧数据：体检关、编译 propose、低风险自动生效与报告自动入库默认开、产出偏好默认。 */
export function parseAgentPrefs(json: string | null | undefined): AgentPrefs {
  const fallback: AgentPrefs = {
    autoLintWeekly: false,
    autoCompile: "propose",
    autoApplyLowRisk: true,
    autoFileReports: true,
    writing: DEFAULT_WRITING_PREFS,
  };
  if (!json) return fallback;
  try {
    const v = JSON.parse(json) as {
      autoLintWeekly?: unknown;
      autoCompile?: unknown;
      autoApplyLowRisk?: unknown;
      autoFileReports?: unknown;
      writing?: unknown;
    };
    return {
      autoLintWeekly: v.autoLintWeekly === true,
      autoCompile: isCompileAutomation(v.autoCompile) ? v.autoCompile : fallback.autoCompile,
      autoApplyLowRisk: v.autoApplyLowRisk !== false,
      autoFileReports: v.autoFileReports !== false,
      writing: parseWritingPrefs(v.writing),
    };
  } catch {
    return fallback;
  }
}

export async function getAgentPrefs(userId: string): Promise<AgentPrefs> {
  const row = await prisma.userPref.findUnique({
    where: { userId_scope: { userId, scope: AGENT_PREF_SCOPE } },
    select: { json: true },
  });
  return parseAgentPrefs(row?.json);
}

/* ── 快照冻结偏好（§6，期⑤）──────────────────────────────────────── */

/**
 * 冻结进快照的形状：scope → 偏好体。范围 = `block:*` + `appearance`。
 *
 * appearance 为什么也冻（2026-11-18 修复"分享页主题不是发布时的"）：
 * 分享页要呈现的是**发布那一刻的样子**——外观换装走 AppearanceSync 消费
 * store 的 appearance scope，把作者的色板一并冻进去，分享页注入后自动
 * 呈现，无需新机制。（早期版本只冻 block:* 的"访客环境自决"口径已按
 * 产品拍板废弃：分享链接是内容的一部分，主题跟着内容走。）
 */
export type FrozenPrefs = Record<string, Record<string, unknown>>;

/**
 * 发布快照用：读发布者的块偏好 + 外观色板并压成一个 JSON 串
 * （Snapshot.prefs / DocSnapshot.prefs 的字段值）。无任何可冻偏好返回 null
 * （旧快照该列就是 NULL，访客走渲染器内置默认）。坏 json 单条降级，不拖死发布。
 */
export async function freezeBlockPrefsJson(userId: string): Promise<string | null> {
  const rows = await prisma.userPref.findMany({
    where: {
      userId,
      OR: [{ scope: { startsWith: "block:" } }, { scope: "appearance" }],
    },
    select: { scope: true, json: true },
  });
  const prefs: FrozenPrefs = {};
  for (const r of rows) {
    try {
      const v = JSON.parse(r.json) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) prefs[r.scope] = v as Record<string, unknown>;
    } catch {
      // 坏 json 单条降级：少冻一条偏好好过发布失败。
    }
  }
  return Object.keys(prefs).length > 0 ? JSON.stringify(prefs) : null;
}

/** 分享页用：解析快照冻结串（不信任存储内容：非对象/坏 json/范围外 scope 全滤掉）。 */
export function parseFrozenPrefs(json: string | null | undefined): FrozenPrefs {
  if (!json) return {};
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    const out: FrozenPrefs = {};
    for (const [k, val] of Object.entries(v)) {
      const allowed = k === "appearance" || k.startsWith("block:");
      if (allowed && val && typeof val === "object" && !Array.isArray(val)) {
        out[k] = val as Record<string, unknown>;
      }
    }
    return out;
  } catch {
    return {};
  }
}
