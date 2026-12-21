"use client";

import { useCallback, useEffect } from "react";
import { usePathname } from "next/navigation";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { SidebarContent, type PendingConversation } from "./SidebarContent";

/**
 * 对话侧边栏的外壳：决定"以什么形态出现"，内容本身在 SidebarContent 里。
 *
 * 两种形态：
 *   - **桌面（lg+）**：常驻左栏，`open` 控制宽度。收起状态记在 localStorage，
 *     下次进来保持原样——侧边栏是"工作台的一部分"，不该每次都重新展开一遍。
 *     这里用宽度过渡而不是条件渲染：折叠时内容被裁掉而不是突然消失，
 *     内层固定 w-72 是为了别让文字在收起过程中被挤着重排。
 *   - **窄屏（< lg）**：Radix Dialog 抽屉（P4 统一浮层口径：焦点陷阱 /
 *     Esc / 外点 / 滚动锁由原语提供），`mobileOpen` 控制。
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

  return (
    <>
      <aside
        className={cn(
          // relative 必须有（理由同 ChatDocSidebar）：收起时防内部绝对定位
          // 元素的包含块穿透到上层，被 overflow-hidden 漏出页面。
          // 透明底：直接露出 body 的顶部高光渐变（surface-highlight → background 360px），
          // 与画布完全同底；写死 bg-background 会盖住渐变，顶部出现色差块。
          "relative hidden shrink-0 overflow-hidden transition-[width] duration-300 ease-out lg:flex lg:flex-col",
          "motion-reduce:transition-none",
          open ? "w-72" : "w-0",
        )}
      >
        <div className="flex w-72 min-h-0 flex-1 flex-col">
          <SidebarContent activeId={activeId} pending={pending} />
        </div>
      </aside>

      <Dialog
        open={mobileOpen}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogContent
          hideClose
          aria-label="历史对话"
          className="left-0 top-0 flex h-full w-[19rem] max-w-[85vw] translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-y-0 border-l-0 p-0 data-[state=open]:slide-in-from-left-full data-[state=closed]:slide-out-to-left-full"
        >
          <DialogTitle className="sr-only">历史对话</DialogTitle>
          <SidebarContent
            activeId={activeId}
            pending={pending}
            onNavigate={close}
            onClose={close}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
