/**
 * 工件预览主题。
 *
 * 主题不是"换一套组件"，而是换一组 CSS 变量：
 * 白名单区块只引用语义变量（--loom-surface / --loom-heading / --loom-btn …），
 * 换主题 = 替换变量表，因此任何新增区块都会自动跟随主题，无需额外适配。
 *
 * 变量默认值定义在 PreviewFrame 的 BASE_CSS 里，这里只列覆盖值，
 * 保证"结构变量"与"配色变量"分离。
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
    swatch: "#0f172a",
    vars: {},
  },
  {
    id: "indigo",
    label: "品牌紫蓝",
    swatch: "#6d5bff",
    vars: {
      "--loom-accent": "#6d5bff",
      "--loom-btn": "#4f46e5",
      "--loom-btn-fg": "#ffffff",
      "--loom-strong": "#1e1b4b",
      "--loom-strong-body": "#c7d2fe",
      "--loom-strong-alt": "#4338ca",
      "--loom-surface-alt": "#f5f5ff",
      "--loom-muted": "#6366f1",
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

export function getPreviewTheme(id: string): PreviewTheme {
  return PREVIEW_THEMES.find((t) => t.id === id) ?? PREVIEW_THEMES[0];
}

/** 把主题编译成可注入 iframe 的 CSS。返回空串表示"用默认变量"。 */
export function themeToCss(id: string): string {
  const theme = getPreviewTheme(id);
  const entries = Object.entries(theme.vars);
  if (entries.length === 0) return "";
  const decls = entries.map(([k, v]) => `  ${k}: ${v};`).join("\n");
  return `:root {\n${decls}\n}`;
}
