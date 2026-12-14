"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import {
  FileText,
  House,
  ListTodo,
  Network,
  Puzzle,
  Settings,
  SquarePen,
  Sun,
  SunMoon,
} from "lucide-react";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

/**
 * 命令面板（P7 收尾，cmdk）：⌘K / Ctrl+K 唤出。
 *
 * 三组内容：静态导航（含左轨目的地 + 二级入口「全部任务与待处理」）、
 * 文档标题搜索（打开时拉一次 `/api/documents` 本地过滤——全文检索留在
 * `/docs` 服务端做，方案 §6.2）、常用动作（明暗三态切换）。
 *
 * 键盘行为全由 cmdk + Radix Dialog 提供：↑↓ 选择、↵ 打开、Esc 关闭、
 * 焦点圈定与归还；这里只负责"打开时取数"和"选中后跳转"。
 */

const NAV_ITEMS = [
  { href: "/today", label: "今天", icon: Sun },
  { href: "/c/new", label: "对话", icon: SquarePen },
  { href: "/docs/wiki", label: "知识库", icon: FileText },
  { href: "/docs/all", label: "全部文档", icon: FileText },
  { href: "/docs/graph", label: "图谱", icon: Network },
  { href: "/today?view=all", label: "全部任务与待处理", icon: ListTodo },
  { href: "/settings/extensions", label: "扩展", icon: Puzzle },
  { href: "/settings", label: "设置", icon: Settings },
  { href: "/", label: "首页", icon: House },
] as const;

interface DocHit {
  id: string;
  title: string;
  inbox: boolean;
}

const THEME_LABEL: Record<string, string> = {
  light: "亮色",
  dark: "暗色",
  system: "跟随系统",
};
const THEME_NEXT: Record<string, "light" | "dark" | "system"> = {
  light: "dark",
  dark: "system",
  system: "light",
};

export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
}) {
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const [docs, setDocs] = useState<DocHit[] | null>(null);

  // 打开时拉一次文档标题；失败就静默降级（导航与动作不受影响）。
  // inbox=all 是显式选择（M6）：面板要能搜到草稿，逐行有「草稿」徽标。
  useEffect(() => {
    if (!open || docs !== null) return;
    let alive = true;
    fetch("/api/documents?inbox=all")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data: { documents?: DocHit[] }) => {
        if (!alive) return;
        setDocs((data.documents ?? []).map(({ id, title, inbox }) => ({ id, title, inbox })));
      })
      .catch(() => {
        if (alive) setDocs([]);
      });
    return () => {
      alive = false;
    };
  }, [open, docs]);

  const run = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  const currentTheme = theme ?? "system";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        aria-label="命令面板"
        className="top-[18%] max-w-xl translate-y-0 overflow-hidden rounded-2xl p-0"
      >
        <DialogTitle className="sr-only">命令面板</DialogTitle>
        <Command loop>
          <CommandInput placeholder="搜索文档，或输入命令…" />
          <CommandList>
            <CommandEmpty>没有匹配项</CommandEmpty>
            <CommandGroup heading="导航">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <CommandItem
                    key={item.href}
                    value={item.label}
                    onSelect={() => run(() => router.push(item.href))}
                  >
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    {item.label}
                  </CommandItem>
                );
              })}
            </CommandGroup>
            {docs && docs.length > 0 ? (
              <>
                <CommandSeparator />
                <CommandGroup heading={`文档 · ${docs.length}`}>
                  {docs.map((doc) => (
                    <CommandItem
                      key={doc.id}
                      value={doc.title}
                      onSelect={() => run(() => router.push(`/docs/${doc.id}`))}
                    >
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{doc.title}</span>
                      {doc.inbox ? (
                        <span className="ml-auto shrink-0 rounded border border-foreground/15 px-1 py-0.5 text-3xs text-muted-foreground">
                          草稿
                        </span>
                      ) : null}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            ) : null}
            <CommandSeparator />
            <CommandGroup heading="动作">
              <CommandItem
                value={`切换明暗（当前：${THEME_LABEL[currentTheme]}）`}
                onSelect={() => run(() => setTheme(THEME_NEXT[currentTheme]))}
              >
                <SunMoon className="size-4 shrink-0 text-muted-foreground" />
                切换明暗（当前：{THEME_LABEL[currentTheme]}）
              </CommandItem>
            </CommandGroup>
          </CommandList>
          <div className="flex items-center justify-between border-t border-foreground/10 px-3 py-2 text-3xs text-muted-foreground">
            <span>↑↓ 选择 · ↵ 打开</span>
            <span>esc 关闭</span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
