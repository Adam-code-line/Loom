/**
 * 画布块颜色归一化的自检。
 *
 *   npx vitest run verify/canvas-color.test.ts
 *
 * 背景：提示词旧示例教模型写 var(--loom-accent-soft)，但该变量只存在于工件
 * iframe，主文档里 fill 解析失败会让 SVG 回落成纯黑——这就是"明亮模式下
 * 示意图变黑块、黑字看不清"的根因。这里守的是归一化的行为边界。
 */
import { check } from "./_harness";
import { normalizeColor } from "../src/lib/chat/canvas-color";

const NODE = "hsl(var(--canvas-node))";
const INK = "hsl(var(--foreground))";

{
  // 提示词旧示例教出来的值，历史消息里仍有——必须兜底。
  const cases = [
    "var(--loom-accent-soft)",
    "var(--loom-accent)",
    "  var(--loom-accent-soft)  ",
  ];
  check(
    "--loom-* 变量（主文档不存在）一律替换",
    cases.every((c) => normalizeColor(c, NODE) === NODE),
    cases.map((c) => `${c} -> ${normalizeColor(c, NODE)}`).join("; "),
  );
}

{
  const cases = ["#000", "#000000", "black", "Black", "rgb(0,0,0)", "rgba(0, 0, 0, 1)", "hsl(0, 0%, 0%)"];
  check(
    "纯黑硬编码替换",
    cases.every((c) => normalizeColor(c, INK) === INK),
    cases.join(", "),
  );
}

{
  const cases = ["#fff", "#ffffff", "white", "rgb(255,255,255)", "hsl(0, 0%, 100%)"];
  check(
    "纯白硬编码替换",
    cases.every((c) => normalizeColor(c, NODE) === NODE),
    cases.join(", "),
  );
}

{
  const ok = ["var(--chart-1)", "var(--canvas-node)", "#f59e0b", "hsl(215 25% 27%)", "currentColor"];
  check(
    "合法颜色原样保留",
    ok.every((c) => normalizeColor(c, INK) === c),
    ok.join(", "),
  );
  // 半透明黑是刻意的视觉效果（阴影 / 蒙层），不动。
  check(
    "半透明黑不归一化",
    normalizeColor("rgba(0,0,0,0.4)", INK) === "rgba(0,0,0,0.4)",
  );
}
