"use client";

import type { ReactNode } from "react";
import { ThemeProvider as NextThemesProvider } from "next-themes";

import { THEME_STORAGE_KEY } from "@/lib/theme/mode";

/**
 * 明暗模式的唯一提供者（next-themes 收编自研 mode.ts，方案 §12.3 期③）。
 *
 * 关键口径：
 *   - `attribute="class"`：项目明暗是 `darkMode: ["class"]` + `.dark` 变量表
 *     （tokens.ts APP_TOKENS.dark），next-themes 只负责决定什么时候挂类；
 *   - `storageKey` 沿用 `loom-theme`：老用户 localStorage 里的三态选择原样
 *     存活（mode.ts 手写时代就是这个键，值格式也一致）；
 *   - `enableColorScheme`（默认开）：浏览器原生控件（滚动条/下拉/日期）跟色，
 *     与手写时代的 `root.style.colorScheme` 等价；
 *   - 防闪烁脚本由 next-themes 自注入（取代原 THEME_BOOTSTRAP_SCRIPT），
 *     `<html suppressHydrationWarning>` 仍必须保留。
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      storageKey={THEME_STORAGE_KEY}
      disableTransitionOnChange
    >
      {children}
    </NextThemesProvider>
  );
}
