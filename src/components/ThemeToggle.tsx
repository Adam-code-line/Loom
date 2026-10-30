"use client";

import { Monitor, Moon, Sun } from "lucide-react";

import { useTheme } from "@/lib/hooks/use-theme";
import type { ThemeMode } from "@/lib/theme/mode";

/**
 * 明暗模式切换：一个按钮在"跟随系统 → 亮 → 暗"之间循环。
 *
 * 三态塞进一个按钮而不是做成下拉菜单，是为了不加依赖（下拉要 radix 的
 * DropdownMenu 或自己写浮层定位）。循环顺序是"先让用户能明确指定，最后
 * 回到跟随系统"，图标显示的是**当前**模式，tooltip 说明点击后会变成什么。
 */
const NEXT: Record<ThemeMode, ThemeMode> = {
  system: "light",
  light: "dark",
  dark: "system",
};

const LABEL: Record<ThemeMode, string> = {
  system: "跟随系统",
  light: "亮色",
  dark: "暗色",
};

export function ThemeToggle() {
  const { mode, mounted, setTheme } = useTheme();

  /**
   * 服务端渲染与首帧都不知道用户选了什么（决定它的那段脚本跑在 React 之前，
   * React 读不到它的结论）。所以先占住同样大小的位置——否则按钮会在
   * hydration 之后突然出现，把右边的元素挤一下。
   */
  if (!mounted) {
    return <span className="size-7 shrink-0 rounded-lg" aria-hidden />;
  }

  const Icon = mode === "dark" ? Moon : mode === "light" ? Sun : Monitor;
  const next = NEXT[mode];

  return (
    <button
      type="button"
      onClick={() => setTheme(next)}
      title={`当前：${LABEL[mode]}（点击切换为${LABEL[next]}）`}
      aria-label={`当前${LABEL[mode]}，切换为${LABEL[next]}`}
      className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-card hover:text-foreground"
    >
      <Icon className="size-4" />
    </button>
  );
}
