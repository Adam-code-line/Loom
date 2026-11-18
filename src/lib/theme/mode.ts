/**
 * 明暗模式的"格式层"：三态类型 + 存储键。
 *
 * **读写与落 DOM 已收编给 next-themes**（2026-11-18，块个性化定制方案
 * §12.3 期③）：ThemeProvider（attribute="class"）负责挂 `.dark` 类、
 * `color-scheme`、防闪烁内联脚本与跨标签同步——这一整套此前是 mode.ts
 * 手写的（THEME_BOOTSTRAP_SCRIPT / applyTheme / use-theme 的系统偏好监听），
 * 换库后全部由它接管，两套实现不再并存。
 *
 * 这个文件留下来的理由只有一个：**存储键与三态语义是契约**——
 * `storageKey` 必须沿用 `loom-theme`（老用户 localStorage 里的选择不能
 * 丢），`ThemeMode` 是 UserMenu / ThemeToggle / use-theme 的类型来源。
 * 别在组件里绕过 ThemeProvider 直接碰存储或 DOM 根节点。
 */

/** 用户可选的三态。`system` 表示"跟随系统偏好"，不是第三种外观。 */
export type ThemeMode = "system" | "light" | "dark";

/** 实际落到界面上的两种外观。 */
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "loom-theme";
