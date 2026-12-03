/**
 * 画布块（canvas ops）颜色的归一化。
 *
 * 提示词教模型用 CSS 变量上色，但模型最常写出三类"坏值"，任何一类在浅色或
 * 深色模式下都会让示意图变成黑块 / 白块：
 *
 *   1. `var(--loom-*)` —— 这组变量来自页面区块的语义 token（见 theme/tokens.ts
 *      的 PREVIEW_TOKEN_DEFAULTS），画布块不消费它；`fill` 解析失败时 SVG 会
 *      回落成**纯黑**。旧提示词示例里的 `var(--loom-accent-soft)` 就属此类，
 *      已存的历史消息仍带着它，渲染层必须兜底；
 *   2. 写死的纯黑 —— 浅色模式下节点变黑块，黑字落在上面直接看不清；
 *   3. 写死的纯白 —— 深色模式下同理。
 *
 * 归一化把它们替换成随明暗模式翻转的主题变量（fallback 由调用方按图元语义给：
 * 节点填充 `--canvas-node`、文字 `--foreground`、线条各自的默认灰）。
 * 模型给的其他合法颜色原样保留——它可能真的想要一个橙色箭头。
 *
 * 纯函数，单测见 `verify/canvas-color.test.ts`。
 */

/** 纯黑：hex / 关键字 / rgb / rgba / hsl。 */
const BLACK =
  /^#000(000)?$|^black$|^rgba?\(\s*0\s*,\s*0\s*,\s*0\s*(,\s*1\s*)?\)$|^hsl\(\s*0\s*,\s*0%\s*,\s*0%\s*\)$/i;
/** 纯白：同上。 */
const WHITE =
  /^#fff(fff)?$|^white$|^rgba?\(\s*255\s*,\s*255\s*,\s*255\s*(,\s*1\s*)?\)$|^hsl\(\s*0\s*,\s*0%\s*,\s*100%\s*\)$/i;

export function normalizeColor(value: string, fallback: string): string {
  const s = value.trim();
  // --loom-* 在主文档解析不到，一律视为无效。
  if (/^var\(--loom-/i.test(s)) return fallback;
  if (BLACK.test(s) || WHITE.test(s)) return fallback;
  return s;
}
