import type { Theme } from "@/lib/extensions/types";

/**
 * Loom 内置默认主题 —— 木色调，赭石棕 + 沙土 + 深咖。
 * 与 globals.css 中的 CSS 变量对齐。
 */
export const defaultTheme: Theme = {
  id: "default",
  displayName: "Loom 默认 · 木色暖调",
  tokens: {
    "--brand-from": "#D4A373",
    "--brand-via": "#A0522D",
    "--brand-to": "#6F4E37",
  },
};

export default defaultTheme;