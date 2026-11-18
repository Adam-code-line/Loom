"use client";

import { useEffect, useState } from "react";
import { useTheme as useNextTheme } from "next-themes";

import type { ResolvedTheme, ThemeMode } from "@/lib/theme/mode";

/**
 * 明暗模式的 React 侧（next-themes 收编自研实现，方案 §12.3 期③）。
 *
 * **真相不在 React 里**：`<html>` 上的 class 和 localStorage 才是真相，
 * 它们由 next-themes 的防闪烁脚本先写好（早于 React）。这里只是把
 * next-themes 的 API 翻译成项目一贯的形状——`{ mode, resolved, mounted,
 * setTheme }`——这样 ThemeToggle / UserMenu 三个消费点**零改动**：
 *
 *   - `mode`：三态选择（SSR 时 next-themes 返回 undefined → 映射成 "system"，
 *     与手写时代的首帧占位一致）；
 *   - `resolved`：实际生效外观（mounted 前 SSR 不知道用户选了什么，
 *     占位 "light"，组件在 mounted 前别渲染依赖主题的东西，否则图标会跳）；
 *   - `mounted`：hydration 完成标记；
 *   - `setTheme`：写三态（system 跟随系统、跨标签同步由 next-themes 管，
 *     手写时代那两个 matchMedia/storage 监听 effect 不再需要）。
 */
export function useTheme() {
  const { theme, resolvedTheme, setTheme } = useNextTheme();
  const [mounted, setMounted] = useState(false);

  // next-themes 的值只有客户端才知道；mounted 前一律占位，避免 hydration 跳变。
  useEffect(() => setMounted(true), []);

  const mode: ThemeMode = theme === "light" || theme === "dark" ? theme : "system";
  const resolved: ResolvedTheme = mounted && resolvedTheme === "dark" ? "dark" : "light";

  return { mode, resolved, mounted, setTheme: (next: ThemeMode) => setTheme(next) };
}
