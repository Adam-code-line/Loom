/**
 * 明暗模式：存储、解析、落 DOM，以及首屏那段防闪烁脚本。
 *
 * 配色本身不在这里——深色变量表在 `tokens.ts` 的 `APP_TOKENS.dark`，
 * 由 Tailwind 写进 `.dark`（`darkMode: ["class"]`）。所以"做暗色模式"
 * 只剩一件事：**决定什么时候给 `<html>` 挂上 `dark` 这个类**。
 *
 * 这是全项目唯一读写主题模式的地方。别在组件里直接碰 `localStorage`
 * 或 `documentElement.classList`，否则首屏脚本与 React 会各写一份。
 */

/** 用户可选的三态。`system` 表示"跟随系统偏好"，不是第三种外观。 */
export type ThemeMode = "system" | "light" | "dark";

/** 实际落到界面上的两种外观。 */
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "loom-theme";

/** 只存 light / dark；`system` 用"没有存过"表示，见 readStoredMode。 */
const DARK_QUERY = "(prefers-color-scheme: dark)";

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "system" || value === "light" || value === "dark";
}

/**
 * 读存储里的选择。读不到（首次访问）一律按 `system`。
 *
 * try/catch 不是多余的：隐私模式 / 禁用 Cookie 时访问 localStorage 会直接抛。
 */
export function readStoredMode(): ThemeMode {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemeMode(value) ? value : "system";
  } catch {
    return "system";
  }
}

export function writeStoredMode(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // 存不进去就只在这一次会话里生效，不影响界面。
  }
}

export function prefersDark(): boolean {
  return window.matchMedia(DARK_QUERY).matches;
}

/** 把三态解析成实际外观：`system` 要看系统偏好。 */
export function resolveMode(mode: ThemeMode): ResolvedTheme {
  if (mode !== "system") return mode;
  return prefersDark() ? "dark" : "light";
}

/**
 * 落到 DOM，返回实际生效的外观。
 *
 * 除了 class 还要设 `color-scheme`：它决定**浏览器原生控件**的颜色——
 * 滚动条、下拉框、日期选择器。只切 class 的话，深色界面上会留一条白滚动条。
 */
export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const resolved = resolveMode(mode);
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;
  return resolved;
}

/**
 * 首屏脚本：**必须**在页面首次绘制之前同步执行。
 *
 * 这就是为什么它是一段字符串、由 layout 内联进 `<head>`，而不是放在组件里：
 * React  hydrated 之后再决定明暗，用户会先看到一帧浅色再跳成深色（闪烁）。
 * 脚本只做"读存储 → 挂 class"这一件事，逻辑与 applyTheme 保持一致。
 *
 * 它改了 `<html>` 的 class，所以 hydration 时 React 看到的 DOM 与服务端
 * 渲染结果不同——`layout.tsx` 的 `suppressHydrationWarning` 正是为这个准备的。
 */
export const THEME_BOOTSTRAP_SCRIPT = `(function(){try{var v=localStorage.getItem("${THEME_STORAGE_KEY}");var d=(v==="light"||v==="dark")?v==="dark":window.matchMedia("${DARK_QUERY}").matches;var r=document.documentElement;r.classList.toggle("dark",d);r.style.colorScheme=d?"dark":"light";}catch(e){}})();`;
