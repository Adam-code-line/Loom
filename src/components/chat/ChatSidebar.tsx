"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";
import { SidebarContent, type PendingConversation } from "./SidebarContent";

/** 抽屉进出场时长，与下面的 duration-* 保持一致。 */
const DRAWER_DURATION = 200;

/**
 * 对话侧边栏的外壳：决定"以什么形态出现"，内容本身在 SidebarContent 里。
 *
 * 两种形态：
 *   - **桌面（lg+）**：常驻左栏，`open` 控制宽度。收起状态记在 localStorage，
 *     下次进来保持原样——侧边栏是"工作台的一部分"，不该每次都重新展开一遍。
 *     这里用宽度过渡而不是条件渲染：折叠时内容被裁掉而不是突然消失，
 *     内层固定 w-72 是为了别让文字在收起过程中被挤着重排。
 *   - **窄屏（< lg）**：浮层抽屉 + 半透明遮罩，`mobileOpen` 控制。
 *     窄屏上侧边栏会盖掉整块对话区，只能按需弹出，不能常驻。
 *
 * 路由一变就自动关抽屉：跳转已经把用户带到新页面了，遮罩还留着会挡住第一眼。
 */
export function ChatSidebar({
  open,
  mobileOpen,
  activeId = null,
  pending = null,
  onCloseMobile,
}: {
  /** 桌面端是否展开。 */
  open: boolean;
  /** 移动端抽屉是否打开。 */
  mobileOpen: boolean;
  activeId?: string | null;
  /** 列表顶部的占位条目：新对话首条消息已发出、服务端还没有它。 */
  pending?: PendingConversation | null;
  onCloseMobile: () => void;
}) {
  const pathname = usePathname();
  const close = useCallback(() => onCloseMobile(), [onCloseMobile]);

  useEffect(() => {
    close();
  }, [pathname, close]);

  // 抽屉的"退场"必须延迟卸载：条件渲染一撤掉节点就没有动画可言了，
  // 所以先播 animate-out，播完（200ms）再真正把它从树里拿掉。
  const [drawerMounted, setDrawerMounted] = useState(mobileOpen);
  const [drawerClosing, setDrawerClosing] = useState(false);

  useEffect(() => {
    if (mobileOpen) {
      setDrawerMounted(true);
      setDrawerClosing(false);
      return;
    }
    if (!drawerMounted) return;

    setDrawerClosing(true);
    const timer = window.setTimeout(() => {
      setDrawerMounted(false);
      setDrawerClosing(false);
    }, DRAWER_DURATION);
    return () => window.clearTimeout(timer);
  }, [mobileOpen, drawerMounted]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseMobile();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  return (
    <>
      <aside
        className={cn(
          // relative 必须有（理由同 ChatDocSidebar）：收起时防内部绝对定位
          // 元素的包含块穿透到上层，被 overflow-hidden 漏出页面。
          "relative hidden shrink-0 overflow-hidden bg-card transition-[width] duration-300 ease-out lg:flex lg:flex-col",
          "motion-reduce:transition-none",
          open
            ? "w-72 border-r border-foreground/[0.08]"
            : "w-0 border-r-0",
        )}
      >
        <div className="flex w-72 min-h-0 flex-1 flex-col">
          <SidebarContent activeId={activeId} pending={pending} />
        </div>
      </aside>

      {drawerMounted ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="关闭侧边栏"
            onClick={close}
            className={cn(
              "absolute inset-0 cursor-default bg-background/60 backdrop-blur-sm",
              "motion-reduce:animate-none",
              drawerClosing
                ? "animate-out fade-out fill-mode-forwards"
                : "animate-in fade-in",
              "duration-200",
            )}
          />
          <aside
            className={cn(
              "absolute inset-y-0 left-0 flex w-[19rem] max-w-[85vw] flex-col border-r border-foreground/[0.08] bg-card shadow-panel-lg",
              "motion-reduce:animate-none",
              drawerClosing
                ? "animate-out slide-out-to-left-full fill-mode-forwards ease-in"
                : "animate-in slide-in-from-left-full ease-out",
              "duration-200",
            )}
          >
            <SidebarContent
              activeId={activeId}
              pending={pending}
              onNavigate={close}
              onClose={close}
            />
          </aside>
        </div>
      ) : null}
    </>
  );
}
