"use client";

import { Command, Keyboard } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * 文档快捷键帮助（D8）。
 *
 * 用 `?` 打开（Shift+/），也可以点工具条上的键盘按钮。弹层走 Radix Dialog：
 * 焦点陷阱、Esc 关闭、关闭后焦点归还触发元素——这三件事不用自己写。
 *
 * 只列**真实存在**的快捷键；没实现的（比如块移动）不写进来，否则帮助本身
 * 就变成了误导。
 */
const GROUPS: Array<{ title: string; items: Array<{ keys: string[]; label: string }> }> = [
  {
    title: "编辑",
    items: [
      { keys: ["Cmd/Ctrl", "S"], label: "保存（通常会自动保存，手动作一次兜底）" },
      { keys: ["Cmd/Ctrl", "Z"], label: "撤销（源码模式）" },
      { keys: ["Cmd/Ctrl", "Shift", "Z"], label: "重做（源码模式）" },
      { keys: ["/"], label: "插入块菜单（光标所在位置）" },
      { keys: ["[", "["], label: "插入 [[ 双链候选" },
    ],
  },
  {
    title: "查找",
    items: [
      { keys: ["Cmd/Ctrl", "F"], label: "打开富文本查找 / 替换" },
      { keys: ["Enter"], label: "下一个匹配（查找框内）" },
      { keys: ["Shift", "Enter"], label: "上一个匹配（查找框内）" },
      { keys: ["Esc"], label: "关闭浮层 / 查找，焦点回到正文" },
    ],
  },
  {
    title: "评论与导航",
    items: [
      { keys: ["Cmd/Ctrl", "Enter"], label: "发表评论 / 快捷评论" },
      { keys: ["?"], label: "打开这份快捷键帮助" },
      { keys: ["Tab"], label: "评论 / 大纲 tab 间切换（焦点在 tab 上时）" },
    ],
  },
];

export function DocShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[80vh] overflow-y-auto print:hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Keyboard className="size-4 text-brand" />
            键盘快捷键
          </DialogTitle>
          <DialogDescription>
            面板打开时按 <Kbd>Esc</Kbd> 关闭，焦点会回到打开它的位置。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-4 grid gap-5 sm:grid-cols-2">
          {GROUPS.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3 className="mb-2 text-2xs font-medium uppercase tracking-wider text-muted-foreground">
                {group.title}
              </h3>
              <dl className="space-y-1.5">
                {group.items.map((item) => (
                  <div key={item.label} className="flex items-start justify-between gap-3">
                    <dt className="text-xs leading-relaxed text-foreground">{item.label}</dt>
                    <dd className="flex shrink-0 items-center gap-0.5">
                      {item.keys.map((key, index) => (
                        // 双链是两次 `[`，按键值做 key 会重复；用位置保证唯一。
                        <Kbd key={`${key}-${index}`}>{key}</Kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>

        <p className="mt-4 flex items-center gap-1.5 border-t border-foreground/[0.06] pt-3 text-2xs text-muted-foreground/70">
          <Command className="size-3" />
          所有组合键在 macOS 用 Cmd、Windows / Linux 用 Ctrl。
        </p>
      </DialogContent>
    </Dialog>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-foreground/15 bg-foreground/[0.04] px-1 font-mono text-3xs text-muted-foreground">
      {children}
    </kbd>
  );
}
