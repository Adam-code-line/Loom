"use client";

import { createContext, useContext } from "react";

/**
 * 壳层右缘让位：AppShell 持有「右侧固定浮层（通知铃铛）需要让出的像素数」。
 * 对话页的文档右栏展开时由 ChatDocSidebar 回报自身宽度，铃铛像头部内容一样
 * 随右栏收展同步左移；离开对话页 / 右栏收起时归零，铃铛回到视口右缘。
 *
 * 不含 Provider 时返回空函数：组件脱离壳层单独渲染不应报错。
 */
export const ShellRightInsetContext = createContext<
  ((px: number) => void) | null
>(null);

export function useShellRightInset(): (px: number) => void {
  const setter = useContext(ShellRightInsetContext);
  return setter ?? (() => {});
}

/**
 * 壳层顶缘对齐：AppShell 持有的通知铃铛固定的 `top` 像素值。
 * 对话页的头部收在四周留边的圆角卡片里，比其它页面的贴顶头部低一截，
 * 由 ChatPanel 实测头部位置后回报，铃铛才能与卡片顶栏垂直居中对齐；
 * 离开对话页时回落到默认值。不含 Provider 时返回空函数。
 */
export const ShellTopInsetContext = createContext<
  ((px: number) => void) | null
>(null);

export function useShellTopInset(): (px: number) => void {
  const setter = useContext(ShellTopInsetContext);
  return setter ?? (() => {});
}
