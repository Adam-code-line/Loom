import { prisma } from "@/lib/db";
import { appearanceCss } from "@/lib/theme/tokens";

/**
 * 用户偏好的服务端读写层（块个性化定制方案 §12.5）。
 *
 * 一张 `UserPref` 表两个用途，scope 区分：
 *   - "appearance"：主题覆写（品牌色板等，期③的落点）；
 *   - "block:<kind>"：块偏好（对应方案 §3 的 BlockPrefs.kinds[kind]）。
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

/** scope 语法：appearance 或 block:<kind>。 */
export function isValidPrefScope(scope: string): boolean {
  return scope === "appearance" || /^block:[a-z0-9_-]+$/.test(scope);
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
 * 只负责切换时的实时换装，两者产出同一份 appearanceCss）。
 * 无偏好 / 默认色板 / 坏 json / 未知色板 → null（不注入，走默认表）。
 */
export async function getAppearanceCssFor(userId: string): Promise<string | null> {
  const row = await prisma.userPref.findUnique({
    where: { userId_scope: { userId, scope: "appearance" } },
    select: { json: true },
  });
  if (!row) return null;
  try {
    const v = JSON.parse(row.json) as { palette?: unknown };
    return typeof v.palette === "string" ? appearanceCss(v.palette) : null;
  } catch {
    return null;
  }
}

/* ── 快照冻结偏好（§6，期⑤）──────────────────────────────────────── */

/** 冻结进快照的形状：scope → 偏好体（只收 block: 前缀，appearance 不冻结——
 *  环境主题是访客自己的，冻结了反而把作者的色板强加给所有人）。 */
export type FrozenPrefs = Record<string, Record<string, unknown>>;

/**
 * 发布快照用：读发布者的全部块偏好并压成一个 JSON 串（Snapshot.prefs /
 * DocSnapshot.prefs 的字段值）。无块偏好返回 null（旧快照该列就是 NULL，
 * 访客走渲染器内置默认）。坏 json 单条降级，不拖死发布。
 */
export async function freezeBlockPrefsJson(userId: string): Promise<string | null> {
  const rows = await prisma.userPref.findMany({
    where: { userId, scope: { startsWith: "block:" } },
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

/** 分享页用：解析快照冻结串（不信任存储内容：非对象/坏 json/非 block scope 全滤掉）。 */
export function parseFrozenPrefs(json: string | null | undefined): FrozenPrefs {
  if (!json) return {};
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    const out: FrozenPrefs = {};
    for (const [k, val] of Object.entries(v)) {
      if (k.startsWith("block:") && val && typeof val === "object" && !Array.isArray(val)) {
        out[k] = val as Record<string, unknown>;
      }
    }
    return out;
  } catch {
    return {};
  }
}
