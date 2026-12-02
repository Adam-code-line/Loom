"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";
import { DocSidebarContent } from "./DocSidebarContent";

/** 抽屉进出场时长，与下面的 duration-* 保持一致。 */
const DRAWER_DURATION = 200;

/**
 * 对话页的**文档侧栏**外壳：形态与 ChatSidebar（左侧历史栏）完全对称，
 * 只是方向在右、内容换成了文档目录 + 预览。
 *
 * 两种形态：
 *   - **桌面（lg+）**：常驻右栏，`open` 控制宽度（宽度过渡而非条件渲染，
 *     折叠时内容被裁掉而不是突然消失；内层固定 w-72 防文字重排）。
 *     展开状态记在 localStorage，进页面保持上一次的选择。
 *   - **窄屏（< lg）**：从右侧滑入的浮层抽屉 + 遮罩，`mobileOpen` 控制。
 *
 * 路由一变就自动关抽屉：跳转已经把用户带到新页面了，遮罩还留着会挡住第一眼。
 */
export function ChatDocSidebar({
  open,
  mobileOpen,
  onCloseMobile,
  onCollapse,
}: {
  /** 桌面端是否展开。 */
  open: boolean;
  /** 移动端抽屉是否打开。 */
  mobileOpen: boolean;
  onCloseMobile: () => void;
  /** 桌面端头部「收起」按钮的回调（展开态的开关收在侧栏自己头部）。 */
  onCollapse?: () => void;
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
          // relative 必须有：收起时 aside 是 static，内部 sr-only / absolute 元素
          // 的包含块会穿透到上层的主体行——overflow-hidden 拦不住包含块在自己
          // 之外的绝对定位后代（CSS 规范行为），1px 的 sr-only 都能把页面撑出
          // 几百px 的横向滚动。relative 让这些元素的包含块落回 aside 自身，
          // 被自己的 overflow-hidden 正常裁掉。
          "relative hidden shrink-0 overflow-hidden bg-card transition-[width] duration-300 ease-out lg:flex lg:flex-col",
          "motion-reduce:transition-none",
          open
            ? "w-80 border-l border-foreground/[0.08] xl:w-96"
            : "w-0 border-l-0",
        )}
      >
        {/* 内层宽度与外层对齐（lg:w-80 / xl:w-96），收起过渡时防文字重排。 */}
        <div className="flex w-80 min-h-0 flex-1 flex-col xl:w-96">
          <DocSidebarContent onCollapse={onCollapse} />
        </div>
      </aside>

      {drawerMounted ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="关闭文档侧栏"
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
              "absolute inset-y-0 right-0 flex w-[19rem] max-w-[85vw] flex-col border-l border-foreground/[0.08] bg-card shadow-panel-lg",
              "motion-reduce:animate-none",
              drawerClosing
                ? "animate-out slide-out-to-right-full fill-mode-forwards ease-in"
                : "animate-in slide-in-from-right-full ease-out",
              "duration-200",
            )}
          >
            <DocSidebarContent onClose={close} />
          </aside>
        </div>
      ) : null}
    </>
  );
}
