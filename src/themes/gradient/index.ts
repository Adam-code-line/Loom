import type { Theme } from "@/lib/extensions/types";

/**
 * 备选主题 —— 焦糖到深咖渐变。同样属于木色家族但更暖更沉。
 * 由 loadExtensions() 自动加载，用户可在「扩展管理」页切换。
 */
export const gradientTheme: Theme = {
  id: "gradient",
  displayName: "Loom · 焦糖到深咖",
  tokens: {
    "--brand-from": "#E6CCB2",
    "--brand-via": "#C97C3F",
    "--brand-to": "#3E2723",
  },
};

export default gradientTheme;