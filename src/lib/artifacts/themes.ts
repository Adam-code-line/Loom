import { BRAND_HEX, NEUTRAL_HEX } from "@/lib/theme/tokens";

/**
 * 工件预览主题。
 *
 * 主题不是"换一套组件"，而是换一组 CSS 变量：
 * 白名单区块只引用语义变量（--loom-surface / --loom-heading / --loom-btn …），
 * 换主题 = 替换变量表，因此任何新增区块都会自动跟随主题，无需额外适配。
 *
 * 变量默认值（= "中性灰"主题）定义在 `lib/theme/tokens.ts` 的 `PREVIEW_TOKEN_DEFAULTS`，
 * 由 Tailwind 的 addBase 插件写进父文档、由 PreviewFrame 内联进 iframe。
 * 这里只列**覆盖值**，保证"结构变量"与"配色变量"分离。
 *
 * 颜色从哪来：有品牌含义的主题（品牌蓝灰）直接引用 `BRAND_HEX` 色阶，
 * 与应用的 --primary / bg-brand 是同一份定义；纯中性主题（中性灰）引用 `NEUTRAL_HEX`。
 * 也就是说，改主题色只需要改 `lib/theme/tokens.ts` 一处，这两套主题会自动跟着走。
 *
 * 例外是"暖调"与"深色"：它们是**内容侧的独立配色**（焦糖 / 夜间），
 * 与品牌色没有关系，也不应该跟着品牌色变，所以这里保留字面色值。
 */

export interface PreviewTheme {
  id: string;
  label: string;
  /** 按钮上用来预览该主题的小色块。 */
  swatch: string;
  /** CSS 变量覆盖表。 */
  vars: Record<string, string>;
}

export const PREVIEW_THEMES: PreviewTheme[] = [
  {
    id: "slate",
    label: "中性灰",
    swatch: NEUTRAL_HEX[900],
    /* 空覆盖表 = 完全用 `PREVIEW_TOKEN_DEFAULTS`。
       这也是"默认主题"的定义方式：默认值即主题本身，不再两处各写一份。 */
    vars: {},
  },
  {
    id: "brand",
    label: "品牌蓝灰",
    swatch: BRAND_HEX[600],
    vars: {
      "--loom-accent": BRAND_HEX[600],
      "--loom-btn": BRAND_HEX[600],
      "--loom-btn-fg": NEUTRAL_HEX[0],
      "--loom-strong": BRAND_HEX[900],
      "--loom-strong-body": BRAND_HEX[200],
      "--loom-strong-alt": BRAND_HEX[700],
      "--loom-surface-alt": BRAND_HEX[50],
      "--loom-muted": BRAND_HEX[500],
    },
  },
  {
    id: "warm",
    label: "暖调",
    swatch: "#c2410c",
    vars: {
      "--loom-surface": "#fffdf9",
      "--loom-surface-alt": "#fdf6ee",
      "--loom-heading": "#1c1917",
      "--loom-body": "#57534e",
      "--loom-muted": "#78716c",
      "--loom-border": "#ece5db",
      "--loom-strong": "#1c1917",
      "--loom-strong-body": "#d6d3d1",
      "--loom-strong-alt": "#57534e",
      "--loom-btn": "#c2410c",
      "--loom-btn-fg": "#ffffff",
      "--loom-accent": "#ea580c",
    },
  },
  {
    id: "midnight",
    label: "深色",
    swatch: "#0b1120",
    vars: {
      "--loom-surface": "#0b1120",
      "--loom-surface-alt": "#111a2e",
      "--loom-heading": "#f1f5f9",
      "--loom-body": "#94a3b8",
      "--loom-muted": "#7c8aa3",
      "--loom-border": "#1e293b",
      "--loom-strong": "#020617",
      "--loom-strong-fg": "#f8fafc",
      "--loom-strong-body": "#94a3b8",
      "--loom-strong-alt": "#334155",
      "--loom-btn": "#6366f1",
      "--loom-btn-fg": "#ffffff",
      "--loom-accent": "#818cf8",
    },
  },
];

/**
 * 旧主题 id → 当前 id。
 * 工件的 themeId 是落库的，改 id 必须留一份映射：否则老数据会静默退回第一个主题，
 * 用户只会看到"我的工件自己换了配色"，很难定位。
 * `indigo`（品牌紫蓝）在主题色统一为蓝灰后改名为 `brand`。
 */
const LEGACY_THEME_IDS: Record<string, string> = {
  indigo: "brand",
};

export function getPreviewTheme(id: string): PreviewTheme {
  const normalized = LEGACY_THEME_IDS[id] ?? id;
  return PREVIEW_THEMES.find((t) => t.id === normalized) ?? PREVIEW_THEMES[0];
}

/** 把主题编译成可注入 iframe 的 CSS。返回空串表示"用默认变量"。 */
export function themeToCss(id: string): string {
  const theme = getPreviewTheme(id);
  const entries = Object.entries(theme.vars);
  if (entries.length === 0) return "";
  const decls = entries.map(([k, v]) => `  ${k}: ${v};`).join("\n");
  return `:root {\n${decls}\n}`;
}
