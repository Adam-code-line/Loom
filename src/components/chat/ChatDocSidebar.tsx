"use client";

import { useCallback, useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useShellRightInset } from "@/components/layout/shell-inset-context";
import type { ConversationSource } from "@/lib/chat/conversation-sources";
import { cn } from "@/lib/utils";
import { DocSidebarContent } from "./DocSidebarContent";
import type { DocSidebarViewProps } from "./doc-sidebar-tabs";

/**
 * 对话页的**文档侧栏**外壳：形态与 ChatSidebar（左侧历史栏）完全对称，
 * 只是方向在右、内容换成了文档目录 + 预览。
 *
 * 两种形态：
 *   - **桌面（lg+）**：常驻右栏，`open` 控制宽度（宽度过渡而非条件渲染，
 *     折叠时内容被裁掉而不是突然消失；内层固定 w-72 防文字重排）。
 *     展开状态记在 localStorage，进页面保持上一次的选择。
 *   - **窄屏（< lg）**：Radix Dialog 抽屉（P4 统一浮层口径），`mobileOpen` 控制。
 *
 * 路由一变就自动关抽屉：跳转已经把用户带到新页面了，遮罩还留着会挡住第一眼。
 */
export function ChatDocSidebar({
  open,
  mobileOpen,
  conversationId = null,
  sources = [],
  view,
  onCloseMobile,
  onCollapse,
}: {
  /** 桌面端是否展开。 */
  open: boolean;
  /** 移动端抽屉是否打开。 */
  mobileOpen: boolean;
  /** 当前会话 id（产出 / 上下文 Tab 的查询按它取数）。 */
  conversationId?: string | null;
  /** 当前对话来源（图片 / 文件 / 链接，来自实时消息）。 */
  sources?: ConversationSource[];
  /** 受控的右栏视图状态（Tab / 产出选中 / 自动打开偏好 / 新产出红点）。 */
  view: DocSidebarViewProps;
  onCloseMobile: () => void;
  /** 桌面端头部「收起」按钮的回调（展开态的开关收在侧栏自己头部）。 */
  onCollapse?: () => void;
}) {
  const pathname = usePathname();
  const close = useCallback(() => onCloseMobile(), [onCloseMobile]);

  useEffect(() => {
    close();
  }, [pathname, close]);

  /**
   * 把展开宽度回报给壳层：右上角的全局通知铃铛按同样的像素左移
   * （见 shell-inset-context），随右栏收展与模型切换器一起被"推"进
   * 对话主列，而不是叠在右栏头上。
   *
   * 量的是**内层定宽容器**（lg 22rem / xl 26rem）：宽度过渡在外层，内层
   * 始终是目标宽度，所以铃铛的 `right` 过渡与右栏的 `width` 过渡
   * 同缓动同节奏，任意时刻两者间距保持一致。窄屏 aside 是 display:none，
   * offsetWidth 为 0（抽屉被 Dialog 遮罩盖住，铃铛无需让位）。
   */
  const setRightInset = useShellRightInset();
  const innerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const report = () => {
      setRightInset(open ? (innerRef.current?.offsetWidth ?? 0) : 0);
    };
    report();
    window.addEventListener("resize", report);
    return () => window.removeEventListener("resize", report);
  }, [open, setRightInset]);

  // 离开对话页时归零，别的页面铃铛回到视口右缘。
  useEffect(() => () => setRightInset(0), [setRightInset]);

  return (
    <>
      <aside
        className={cn(
          // relative 必须有：收起时 aside 是 static，内部 sr-only / absolute 元素
          // 的包含块会穿透到上层的主体行——overflow-hidden 拦不住包含块在自己
          // 之外的绝对定位后代（CSS 规范行为），1px 的 sr-only 都能把页面撑出
          // 几百px 的横向滚动。relative 让这些元素的包含块落回 aside 自身，
          // 被自己的 overflow-hidden 正常裁掉。
          // 背景透明：底色由外层统一的圆角主卡片提供（与对话区合为一体）。
          // 去面板化（Qoder 式）：不再画贯穿全高的竖向分隔线，两区靠同一底色、
          // 留白与对齐的顶栏自然区分，避免右栏看起来像"卡片里又嵌了一个面板"。
          "relative hidden shrink-0 overflow-hidden transition-[width] duration-300 ease-out lg:flex lg:flex-col",
          "motion-reduce:transition-none",
          open ? "w-[22rem] xl:w-[26rem]" : "w-0",
        )}
      >
        {/* 内层宽度与外层对齐（lg 22rem / xl 26rem），收起过渡时防文字重排。 */}
        <div
          ref={innerRef}
          className="flex w-[22rem] min-h-0 flex-1 flex-col xl:w-[26rem]"
        >
          <DocSidebarContent
            conversationId={conversationId}
            sources={sources}
            view={view}
            onCollapse={onCollapse}
          />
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
          aria-label="文档侧栏"
          className="left-auto right-0 top-0 flex h-full w-[21rem] max-w-[88vw] translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-y-0 border-r-0 p-0 data-[state=open]:slide-in-from-right-full data-[state=closed]:slide-out-to-right-full"
        >
          <DialogTitle className="sr-only">文档侧栏</DialogTitle>
          <DocSidebarContent
            conversationId={conversationId}
            sources={sources}
            view={view}
            onClose={close}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
