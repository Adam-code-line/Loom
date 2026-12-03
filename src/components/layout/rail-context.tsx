"use client";

import { createContext, useContext } from "react";

/**
 * 左轨抽屉的开合状态（P4 织机壳）：AppShell 持有，RailMenuButton
 * （页面头部里的汉堡键）与移动端抽屉共用。桌面端左轨常驻，按钮隐藏。
 */
export const RailContext = createContext<{
  open: boolean;
  setOpen: (open: boolean) => void;
} | null>(null);

export function useRail() {
  const ctx = useContext(RailContext);
  if (!ctx) throw new Error("RailMenuButton 必须渲染在 AppShell 里");
  return ctx;
}
