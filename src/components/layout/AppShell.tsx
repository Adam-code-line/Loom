"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { CommandPalette } from "./CommandPalette";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { PageTransition } from "./PageTransition";
import { Rail } from "./Rail";
import { RailContext } from "./rail-context";

/**
 * 织机壳（P4）：全站应用页的统一外框——左侧一列常驻机架（Rail），
 * 右侧内容列独立滚动。登录页 / 首页 / 分享页不包这层。
 *
 * 布局：外壳 `h-dvh overflow-hidden`，内容列自己 `overflow-y-auto`——
 * 各页原有的 sticky 头部在内容列内继续成立；对话页的 ChatPanel 以
 * `h-full` 撑满内容列（壳内不再出现第二个视口高度）。
 *
 * 移动端（<lg）：左轨收进 Radix Dialog 抽屉，页面头部的 RailMenuButton
 * 打开；Esc / 点遮罩关闭、焦点圈定全由 Dialog 原语提供。
 */
export function AppShell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const pathname = usePathname();
  const scrollRef = useRef<HTMLDivElement>(null);

  /**
   * 列表 ↔ 阅读的滚动记忆。
   *
   * 内容列是自定义滚动容器，浏览器的 window 滚动恢复管不到它；
   * 这里按 pathname 把 scrollTop 记进 sessionStorage，返回时恢复。
   * 新页面没有记录就回到顶部，避免上一页的位置"漂"到下一篇。
   */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let last = 0;
    const onScroll = () => {
      const now = window.performance.now();
      if (now - last < 120) return;
      last = now;
      try {
        sessionStorage.setItem(`loom:scroll:${window.location.pathname}`, String(el.scrollTop));
      } catch {
        // 隐身模式 / 存储禁用：滚动记忆失效不影响阅读。
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let saved: string | null = null;
    try {
      saved = sessionStorage.getItem(`loom:scroll:${pathname}`);
    } catch {
      saved = null;
    }
    el.scrollTop = saved ? Number(saved) || 0 : 0;
  }, [pathname]);

  // ⌘K / Ctrl+K 全局唤出命令面板（preventDefault 挡掉浏览器的地址栏搜索）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <RailContext.Provider value={{ open, setOpen }}>
      <div className="flex h-dvh overflow-hidden bg-transparent">
        <aside className="hidden w-14 shrink-0 flex-col border-r border-foreground/[0.08] bg-card/50 lg:flex print:hidden">
          <Rail onOpenCommand={() => setCmdOpen(true)} />
        </aside>
        <div
          ref={scrollRef}
          className="relative flex min-w-0 flex-1 flex-col overflow-y-auto overflow-x-clip"
        >
          <PageTransition>{children}</PageTransition>
          {/* 全局通知中心：fixed 挂在视口右上角，覆盖所有应用页；
              放在 PageTransition 外，避免切换动画的 transform 破坏固定定位；
              right-6 避开内容列右缘的纵向滚动条。 */}
          <div className="pointer-events-none fixed right-6 top-2.5 z-40 print:hidden">
            <div className="pointer-events-auto">
              <NotificationBell />
            </div>
          </div>
        </div>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          hideClose
          aria-label="导航"
          className="left-0 top-0 flex h-full w-60 max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-y-0 border-l-0 p-0 data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left"
        >
          <DialogTitle className="sr-only">导航</DialogTitle>
          <Rail
            expanded
            onNavigate={() => setOpen(false)}
            onOpenCommand={() => {
              setOpen(false);
              setCmdOpen(true);
            }}
          />
        </DialogContent>
      </Dialog>

      <CommandPalette open={cmdOpen} onOpenChange={setCmdOpen} />
    </RailContext.Provider>
  );
}
