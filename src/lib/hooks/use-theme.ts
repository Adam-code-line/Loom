"use client";

import { useCallback, useEffect, useState } from "react";

import {
  THEME_STORAGE_KEY,
  applyTheme,
  readStoredMode,
  type ResolvedTheme,
  type ThemeMode,
} from "@/lib/theme/mode";

/**
 * 明暗模式的 React 侧。
 *
 * **真相不在 React 里**：`<html>` 上的 class 和 localStorage 才是真相，
 * 而且它们由 layout 里那段首屏脚本先写好（早于 React）。这里只负责
 *   - 把用户的选择写进去；
 *   - 把"当前实际是什么外观"报给组件（用来画图标）。
 *
 * 所以不要试图在这里存一份"当前主题"当真相——那会变成第二份状态，
 * 还要写同步代码；而首屏那次无论如何都得靠脚本。
 *
 * `mounted` 是必须有的：服务端渲染时不知道用户选了什么（脚本还没跑），
 * 首帧只能给一个占位值。组件在 `mounted` 之前不要渲染依赖主题的东西，
 * 否则图标会在 hydration 后跳一下。
 */
export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>("system");
  const [resolved, setResolved] = useState<ResolvedTheme>("light");
  const [mounted, setMounted] = useState(false);

  // 挂载后才读存储：SSR 阶段没有 localStorage，读它必然造成 hydration 不一致。
  useEffect(() => {
    setMode(readStoredMode());
    setMounted(true);
  }, []);

  // 模式变了 → 落 DOM。
  useEffect(() => {
    if (!mounted) return;
    setResolved(applyTheme(mode));
  }, [mode, mounted]);

  // 选了"跟随系统"时，系统偏好中途改变也要跟着变（例如日落到点自动切暗）。
  useEffect(() => {
    if (!mounted || mode !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setResolved(applyTheme("system"));
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [mode, mounted]);

  // 另一个标签页改了主题：这边也跟着变，否则两个页面看起来是两套设置。
  useEffect(() => {
    if (!mounted) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== THEME_STORAGE_KEY) return;
      setMode(readStoredMode());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [mounted]);

  const setTheme = useCallback((next: ThemeMode) => {
    writeStored(next);
    setMode(next);
  }, []);

  return { mode, resolved, mounted, setTheme };
}

/** 单独包一层：写失败不该影响界面（隐私模式）。 */
function writeStored(mode: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // 存不下就只在当前会话生效。
  }
}
