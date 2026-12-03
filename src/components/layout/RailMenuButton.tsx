"use client";

import { Menu } from "lucide-react";

import { useRail } from "./rail-context";

/** 页面头部里的左轨入口（<lg 才显示；桌面端左轨常驻，按钮无意义）。 */
export function RailMenuButton() {
  const { setOpen } = useRail();
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      title="打开导航"
      aria-label="打开导航"
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-foreground/12 bg-card text-muted-foreground transition hover:text-foreground lg:hidden"
    >
      <Menu className="size-3.5" />
    </button>
  );
}
