"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";

import { insertableBlocks, type InsertableBlock } from "@/lib/documents/serialize";

/**
 * 插入块菜单（工具栏与块操作条共用）。
 *
 * 抽出来的原因不是"复用三行 JSX"，而是**两个入口的语义必须不同却长得一样**：
 *   - 工具栏：追加到文末（"再加一段"）；
 *   - 块操作条：插在这一块**下方**（"我要在这里加"）。
 * 共用菜单只负责"选哪种块"，插在哪由调用方的 `onPick` 决定。
 *
 * 三个细节：
 *   - `onOpenChange` 让外层（DocBlock）在菜单打开时把工具条**钉住**，
 *     否则鼠标一离开块，`group-hover` 的 opacity 把菜单一起藏了；
 *   - 遮罩是一个铺满视口的按钮，而不是监听 document 点击：
 *     少一个 effect，也不会误关掉同一次点击刚打开的菜单；
 *   - Esc 关闭：菜单里有 code 标签，看着像调试面板，更要有键盘出口。
 */
export function InsertBlockMenu({
  onPick,
  label = "插入块",
  align = "left",
  compact = false,
  open: controlledOpen,
  onOpenChange,
}: {
  onPick: (entry: InsertableBlock) => void;
  /** 无障碍标签 + tooltip；compact 下没有可见文字，靠它说明。 */
  label?: string;
  align?: "left" | "right";
  /** 紧凑模式：方形图标按钮，用于块操作条。 */
  compact?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const open = controlledOpen ?? innerOpen;

  function setOpen(next: boolean) {
    if (controlledOpen === undefined) setInnerOpen(next);
    onOpenChange?.(next);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // setOpen 是稳定的闭包（只用 setState 与 prop 回调）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const menu = insertableBlocks();

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className={
          compact
            ? `inline-flex size-6 cursor-pointer items-center justify-center rounded transition ${
                open
                  ? "bg-foreground/[0.08] text-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              }`
            : "inline-flex cursor-pointer items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground"
        }
      >
        {compact ? (
          <Plus className="size-3" />
        ) : (
          <>
            <Plus className="size-3" />
            插入块
            <ChevronDown className="size-3 opacity-60" />
          </>
        )}
      </button>

      {open ? (
        <>
          <button
            type="button"
            aria-label="关闭菜单"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-10 cursor-default"
          />
          <div
            role="menu"
            className={`absolute top-full z-20 mt-1 w-44 overflow-hidden rounded-lg border border-foreground/12 bg-card shadow-panel-lg ${
              align === "right" ? "right-0" : "left-0"
            }`}
          >
            {menu.map((entry) => (
              <button
                key={entry.kind}
                type="button"
                role="menuitem"
                onClick={() => {
                  onPick(entry);
                  setOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-foreground transition hover:bg-muted/60"
              >
                {entry.label}
                <code className="font-mono text-[10px] text-muted-foreground">
                  {entry.kind}
                </code>
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
