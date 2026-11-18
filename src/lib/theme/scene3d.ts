import { BRAND_HEX, NEUTRAL_HEX } from "./tokens";

/**
 * scene3d 的调色板与颜色解析 —— 为什么放在 theme 层：
 *
 *   - WebGL 的 uniform 吃不下 CSS 变量，材质颜色必须是 hex（与 ChartBlock 的
 *     "SVG attribute 对 var() 不可靠"是同一类问题）；
 *   - 但"渲染器不许写死色值"的规矩对 WebGL 同样成立（verify/theme-tokens
 *     会扫描渲染器文件），所以 hex 的唯一出口仍是 tokens 派生，渲染器只调用本模块；
 *   - verify 回归只依赖 `src/lib/**`，颜色解析放这里才能被直接测试。
 *
 * 调色板词汇表会进提示词（schema 的 describe），所以名字必须短、确定、可拼读：
 *   - `brand` / `brand-strong`：品牌色两档（Loom 蓝）。语义上属于"标识"位置，
 *     不要给一堆对象全用 brand——那是 §6 禁止的"装饰滥用"。
 *   - `neutral-0` ~ `neutral-900`：slate 中性灰阶（数据 / 结构的默认色族）。
 *   - 6 位 hex：模型真的需要某个具体颜色时的出口（如化学结构的标准配色）。
 */

/** 具名调色板：全部由 tokens 派生，本文件不新增任何色值。 */
export const SCENE3D_PALETTE: Record<string, string> = {
  brand: BRAND_HEX[500],
  "brand-strong": BRAND_HEX[700],
  // brand-50…900：与 tokens.ts 的 PALETTE_TOKEN_HEX（用户块偏好色板的
  // 词汇表）同名同值——用户偏好进提示词时写的就是这些名字，模型产出
  // 对象色用同一词汇，渲染端必然可解析。
  ...Object.fromEntries(
    Object.entries(BRAND_HEX).map(([step, hex]) => [`brand-${step}`, hex]),
  ),
  ...Object.fromEntries(
    Object.entries(NEUTRAL_HEX).map(([step, hex]) => [`neutral-${step}`, hex]),
  ),
};

/**
 * 未指定颜色时的默认系列色（按对象序号循环）。
 *
 * 与图表同理：数据/结构用中性灰阶区分，不与品牌色抢占注意力。
 * 刻意取 300~600 这一段**中间灰**：两端（近白 / 近黑）会在某一侧模式的
 * 卡片底上消失，中间段两套模式下都可见；材质自带的明暗着色再补足层次。
 */
export const SCENE3D_SERIES = [
  NEUTRAL_HEX[500],
  NEUTRAL_HEX[700],
  NEUTRAL_HEX[400],
  NEUTRAL_HEX[600],
  NEUTRAL_HEX[300],
] as const;

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * 解析一个对象的颜色。
 *
 *   - 具名（brand / neutral-xxx）→ 查调色板；
 *   - 6 位 hex → 原样放行（校验层已限长，渲染层不解释它）；
 *   - 其余（写错的名字、奇怪的字符串）→ **不报错**，回落到系列色——
 *     与 blocks-parser 的降级哲学一致：模型写坏一个字段不该让整块场景挂掉。
 */
export function resolveScene3dColor(
  name: string | undefined,
  seriesIndex: number,
  /** 用户块偏好的色板（hex 序列）：只接管"没指定颜色"的回落分支——
   * 具名/hex 是模型或用户的显式意图，永远优先（fill-missing 语义）。 */
  userPalette?: readonly string[],
): string {
  if (name) {
    const named = SCENE3D_PALETTE[name];
    if (named) return named;
    if (HEX_RE.test(name)) return name;
  }
  const series = userPalette && userPalette.length > 0 ? userPalette : SCENE3D_SERIES;
  return series[seriesIndex % series.length];
}
