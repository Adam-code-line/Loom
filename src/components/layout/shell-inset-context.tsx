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
