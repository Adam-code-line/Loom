"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { CommandPalette } from "./CommandPalette";
import { NotificationBell } from "@/components/notifications/NotificationBell";
import { PageTransition } from "./PageTransition";
import { Rail } from "./Rail";
import { RailContext } from "./rail-context";
import { ShellRightInsetContext, ShellTopInsetContext } from "./shell-inset-context";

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
  /**
   * 右缘让位宽度：对话页文档右栏展开时由 ChatDocSidebar 回报（见
   * shell-inset-context），通知铃铛与右栏同步左移，浮在对话主列上
   * 而不是叠在右栏头上；其它页面无人回报，保持 0。
   */
  const [rightInset, setRightInset] = useState(0);
  /**
   * 通知铃铛的 top：默认贴顶页头（h-14 内垂直居中）的 10px；
   * 对话页头部嵌在留边卡片里，由 ChatPanel 实测后回报（见 shell-inset-context）。
   */
  const [topInset, setTopInset] = useState(10);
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
      <ShellRightInsetContext.Provider value={setRightInset}>
        <ShellTopInsetContext.Provider value={setTopInset}>
        <div className="flex h-dvh overflow-hidden bg-transparent">
          {/* 与对话历史侧栏一致：透明底 + 无竖分隔线，直接融入画布渐变，避免割裂。 */}
          <aside className="hidden w-14 shrink-0 flex-col lg:flex print:hidden">
            <Rail onOpenCommand={() => setCmdOpen(true)} />
          </aside>
          <div
            ref={scrollRef}
            className="relative flex min-w-0 flex-1 flex-col overflow-y-auto overflow-x-clip"
          >
            <PageTransition>{children}</PageTransition>
            {/* 全局通知中心：fixed 挂在视口右上角，覆盖所有应用页；
                放在 PageTransition 外，避免切换动画的 transform 破坏固定定位。
                基础 right=24 避开内容列右缘的纵向滚动条；rightInset 由对话页
                文档右栏回报，铃铛与右栏收展（300ms ease-out）同步左移，始终
                浮在对话主列顶栏让出的 pr-16 区域里。 */}
            <div
              className="pointer-events-none fixed z-40 transition-[right,top] duration-300 ease-out motion-reduce:transition-none print:hidden"
              style={{ top: topInset, right: 24 + rightInset }}
            >
              <div className="pointer-events-auto">
                <NotificationBell />
              </div>
            </div>
          </div>
        </div>
        </ShellTopInsetContext.Provider>
      </ShellRightInsetContext.Provider>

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
