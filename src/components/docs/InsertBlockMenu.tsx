"use client";

import { useState } from "react";
import { ChevronDown, Plus } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { insertableBlocks, type InsertableBlock } from "@/lib/documents/serialize";

/**
 * 插入块菜单（工具栏与块操作条共用）。
 *
 * 抽出来的原因不是"复用三行 JSX"，而是**两个入口的语义必须不同却长得一样**：
 *   - 工具栏：追加到文末（"再加一段"）；
 *   - 块操作条：插在这一块**下方**（"我要在这里加"）。
 * 共用菜单只负责"选哪种块"，插在哪由调用方的 `onPick` 决定。
 *
 * 两个细节（P3 起由 Radix DropdownMenu 承接其余）：
 *   - `onOpenChange` 让外层（DocBlock）在菜单打开时把工具条**钉住**，
 *     否则鼠标一离开块，`group-hover` 的 opacity 把菜单一起藏了；
 *   - 受控开合保留原来的接口形状（controlledOpen ?? 内部 state）。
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

  const menu = insertableBlocks();

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={label}
          aria-label={label}
          className={
            compact
              ? `inline-flex size-6 cursor-pointer items-center justify-center rounded transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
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
      </DropdownMenuTrigger>

      <DropdownMenuContent className="w-44" align={align === "right" ? "end" : "start"}>
        {menu.map((entry) => (
          <DropdownMenuItem
            key={entry.kind}
            onSelect={() => onPick(entry)}
            className="justify-between"
          >
            {entry.label}
            <code className="font-mono text-2xs text-muted-foreground">
              {entry.kind}
            </code>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
