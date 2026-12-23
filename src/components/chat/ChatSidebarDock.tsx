"use client";

import { useMediaQuery } from "@/lib/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { useChatWorkspace } from "./chat-workspace-context";
import { DOC_SIDEBAR_TABS } from "./doc-sidebar-tabs";

/**
 * 右栏收起态的悬浮 tab 入口（Qoder 式）。
 *
 * 替代原先右侧中部单个固定按键：竖向胶囊贴着右缘悬浮，三个图标对应
 * 「我的文档 / 产出 / 上下文」，点哪个就直接展开右栏到哪个 Tab，与右栏
 * 三 Tab 结构一致。桌面展开后自动隐藏（收起由右栏头部的收起按钮负责）；
 * 窄屏抽屉不占常驻宽度，所以悬浮 tab 始终保留。
 */
export function ChatSidebarDock({ scrollbarInset = 0 }: { scrollbarInset?: number }) {
  const { docSidebarOpen, openDocSidebar, openMobileDocSidebar, docSidebarView } =
    useChatWorkspace();
  const isDesktop = useMediaQuery("(min-width: 1024px)", true);

  return (
    <div
      role="tablist"
      aria-label="打开右侧栏"
      aria-orientation="vertical"
      style={{ right: scrollbarInset }}
      className={cn(
        "absolute right-0 top-1/2 z-20 -translate-y-1/2 flex-col items-center gap-0.5 rounded-l-2xl border border-r-0 border-foreground/[0.08] bg-card p-1 shadow-panel",
        docSidebarOpen ? "flex lg:hidden" : "flex",
      )}
    >
      {DOC_SIDEBAR_TABS.map(({ value, label, title, icon: Icon }) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={false}
          title={`${title}（打开右栏）`}
          onClick={() => {
            if (isDesktop) openDocSidebar(value);
            else openMobileDocSidebar(value);
          }}
          className="relative flex size-8 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Icon className="size-4" aria-hidden />
          <span className="sr-only">{label}</span>
          {value === "outputs" && docSidebarView.hasNewOutput ? (
            <span
              className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-brand"
              aria-label="有新产出"
            />
          ) : null}
        </button>
      ))}
    </div>
  );
}
