import { paletteHexFromIds } from "@/lib/theme/tokens";

/**
 * 块偏好模型 + 渲染合并 + 提示注入构建（块个性化定制方案 §3/§4，期④）。
 *
 * 存储形态：UserPref 表 scope = `block:<kind>`，json 即本文件的 BlockKindPref
 * （方案 §3 里 BlockPrefs.kinds[kind] 的一个格子——一张表一个 kind，不需要
 * 外层 kinds 壳）。
 *
 * 三条硬规矩（§3，实现即规矩）：
 *   1. defaults 字段面 = PREF_FIELDS[kind]，是 editSchema 可编辑面的交集；
 *      坐标类永不进偏好，title/caption 是单块内容也不进；
 *   2. 覆盖语义 **fill-missing**：块 props 已有的值（含用户就地编辑）不动，
 *      偏好只补缺——"单块手动编辑 > 全局偏好"的优先序；
 *   3. palette 只收 tokens.ts 的 token 名（PALETTE_TOKEN_HEX），不收自由 hex。
 */

export interface BlockKindPref {
  /** 色板：token 名有序数组（brand-600 / neutral-300…），系列色按序取。 */
  palette?: string[];
  /** 该类块的默认字段值（字段面 = PREF_FIELDS[kind]）。 */
  defaults?: Record<string, unknown>;
  /** 结构偏好（自然语言，只进提示词——渲染层无法事后纠正结构，§4.2）。 */
  structural?: string;
  /** 按块类型开关（默认开；关掉后该 kind 完全走内置默认）。 */
  enabled?: boolean;
}

/**
 * 解析并验证一块偏好体。偏好是用户档数据，读进来必须先过这里——
 * 坏 json / 旧版本 / 手改的存储都不能拖垮渲染（降级返回 null 走内置默认）。
 */
export function parseBlockKindPref(value: unknown): BlockKindPref | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const pref: BlockKindPref = {};
  if (Array.isArray(v.palette)) {
    const ids = v.palette.filter((x): x is string => typeof x === "string");
    if (ids.length > 0) pref.palette = ids.slice(0, 8);
  }
  if (v.defaults && typeof v.defaults === "object" && !Array.isArray(v.defaults)) {
    pref.defaults = v.defaults as Record<string, unknown>;
  }
  if (typeof v.structural === "string" && v.structural.trim()) {
    pref.structural = v.structural.trim().slice(0, 200);
  }
  if (typeof v.enabled === "boolean") pref.enabled = v.enabled;
  // 三个有效载荷都没有 → 空偏好，等价于没设过。
  return Object.keys(pref).length > 0 ? pref : null;
}

/**
 * 每类块的"可偏好字段"白名单（defaults 的字段面）。
 *
 * 取舍依据（§3 规矩 1 + §10 不做清单）：
 *   - chart：产出 schema 里的正交取参字段——图型与轴键是"每次都要重选、
 *     选完其实每次都一样"的典型；title/data 是单块内容，不进；
 *   - canvas / scene3d：payload 几乎全是数据（ops / objects 数组），
 *     没有值得固化的标量字段——它们的偏好通道是 palette（渲染 fallback）
 *     与 structural（提示词），见 PREF_FIELDS 空数组的含义。
 */
export const PREF_FIELDS: Record<string, readonly string[]> = {
  chart: ["chartType", "xKey", "yKeys", "nameKey", "valueKey"],
  canvas: [],
  scene3d: [],
};

/**
 * 渲染合并（§4.1 硬保证）：纯函数，缺了才补（fill-missing），已有值不动。
 * 各渲染器在取色/取参路径上调用；老内容（偏好设置之前的块）立即换装。
 */
export function applyBlockDefaults(
  kind: string,
  props: Record<string, unknown>,
  pref?: BlockKindPref | null,
): Record<string, unknown> {
  if (!pref || pref.enabled === false) return props;
  const fields = PREF_FIELDS[kind];
  if (!fields?.length || !pref.defaults) return props;
  const out: Record<string, unknown> = { ...props };
  for (const field of fields) {
    if (out[field] === undefined && pref.defaults[field] !== undefined) {
      out[field] = pref.defaults[field];
    }
  }
  return out;
}

/** 用户色板 → 具体 hex 序列（非法条目滤掉；全非法返回 null 回落内置）。 */
export function userPaletteHex(pref?: BlockKindPref | null): string[] | null {
  if (!pref || pref.enabled === false) return null;
  return paletteHexFromIds(pref.palette);
}

/** 结构偏好的提示词截断长度：一条说清习惯就够，预算是整节 ~200 token。 */
const STRUCTURAL_CLIP = 80;
/** 整节预算（§4.2）：~200 token ≈ 800 字符，超了截断不再追加。 */
const SECTION_BUDGET = 800;

const KIND_LABEL: Record<string, string> = {
  chart: "图表",
  canvas: "画布",
  scene3d: "3D 场景",
};

/**
 * 生成注入（§4.2 软引导）：把用户偏好压成一节追加进系统提示。
 *
 * 属性分工（§4.2 表）：defaults 写成"默认 X=Y"（渲染层反正会兜底，注入是
 * 省得渲染纠正）；scene3d 的色板写 token 名（模型产出对象色的词汇表就是
 * SCENE3D_PALETTE）；canvas 的色板写 hex（canvas 图元吃 hex / CSS 变量，
 * 不认具名色）；structural 原样（截断）。disabled 的 kind 不进。
 *
 * @param prefsByScope 偏好快照（usePrefsStore.getState().prefs 的形状）
 * @returns 无有效偏好时返回 null（不注入，提示词保持原样）
 */
export function blockPrefsPromptSection(
  prefsByScope: Record<string, Record<string, unknown>>,
): string | null {
  const lines: string[] = [];
  let budget = SECTION_BUDGET;
  for (const [scope, raw] of Object.entries(prefsByScope)) {
    if (!scope.startsWith("block:")) continue;
    const pref = parseBlockKindPref(raw);
    if (!pref || pref.enabled === false) continue;
    const kind = scope.slice("block:".length);
    const bits: string[] = [];

    const defaults = pref.defaults ?? {};
    const allowed = PREF_FIELDS[kind];
    // 字符串值不加引号（chartType=bar 比 chartType="bar" 省 token 且更像指令）。
    const fmt = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));
    const pairs =
      allowed?.length
        ? allowed.filter((f) => defaults[f] !== undefined).map((f) => `${f}=${fmt(defaults[f])}`)
        : [];
    if (pairs.length > 0) bits.push(`默认 ${pairs.join("、")}`);

    if (pref.palette && pref.palette.length > 0) {
      if (kind === "scene3d") {
        bits.push(`色板 [${pref.palette.join(", ")}]（具名色）`);
      } else {
        const hexes = paletteHexFromIds(pref.palette);
        if (hexes) bits.push(`色板 hex [${hexes.join(", ")}]`);
      }
    }
    if (pref.structural) bits.push(`结构偏好：${pref.structural.slice(0, STRUCTURAL_CLIP)}`);
    if (bits.length === 0) continue;

    const line = `- ${KIND_LABEL[kind] ?? kind}：${bits.join("；")}`;
    if (line.length > budget) break;
    budget -= line.length;
    lines.push(line);
  }
  if (lines.length === 0) return null;
  return `【用户的块偏好】（产出相关类型块时遵守）
${lines.join("\n")}`;
}
