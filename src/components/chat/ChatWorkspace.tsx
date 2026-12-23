"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import { ChatSidebar } from "./ChatSidebar";
import { ChatDocSidebar } from "./ChatDocSidebar";
import {
  ChatWorkspaceContext,
  type ChatWorkspaceValue,
} from "./chat-workspace-context";
import type { DocSidebarTab, DocSidebarViewProps } from "./doc-sidebar-tabs";
import type { ConversationSource } from "@/lib/chat/conversation-sources";
import type { PendingConversation } from "./SidebarContent";

/** 桌面端侧边栏展开状态的本地存储键。 */
const SIDEBAR_STORAGE_KEY = "loom:chat-sidebar-open";

/** 桌面端文档侧栏展开状态的本地存储键。 */
const DOC_SIDEBAR_STORAGE_KEY = "loom:chat-doc-sidebar-open";

/** 新产出自动在右栏打开的本地偏好键（默认开启）。 */
const OUTPUT_AUTO_OPEN_STORAGE_KEY = "loom:chat-output-auto-open";

/**
 * 聊天工作台：挂在 `/c` layout 上，**不随 `/c/<id>` 参数变化重挂**。
 *
 * 为什么必须放在 layout：Next 的动态段 state key 包含参数值
 * （`createRouterCacheKey` 会把 `[conversationId, id, d]` 拼成 key），
 * 切换会话时页面组件会被重建。侧栏若留在页面里，已选文档、搜索词、
 * 预览滚动位置都会跟着丢；放到 layout 后它们在整个 `/c/*` 生命周期内常驻。
 *
 * 页面（ChatPanel）通过 `ChatWorkspaceContext` 回报当前会话 id 与新会话占位行。
 * 右栏的 Tab / 产出选中 / 自动打开偏好同样收在这里：悬浮 tab、侧栏头部与
 * 后续的「新产出自动弹出」共用同一份受控状态。
 */
export function ChatWorkspace({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [docSidebarOpen, setDocSidebarOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileDocSidebarOpen, setMobileDocSidebarOpen] = useState(false);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [docSidebarTab, setDocSidebarTab] = useState<DocSidebarTab>("docs");
  const [outputDocId, setOutputDocId] = useState<string | null>(null);
  const [outputAutoOpen, setOutputAutoOpen] = useState(true);
  const [hasNewOutput, setHasNewOutput] = useState(false);
  const [reportedId, setReportedId] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingConversation | null>(null);
  const [conversationSources, setConversationSources] = useState<ConversationSource[]>([]);

  useEffect(() => {
    const stored = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (stored !== null) setSidebarOpen(stored === "1");
    const storedDoc = window.localStorage.getItem(DOC_SIDEBAR_STORAGE_KEY);
    if (storedDoc !== null) setDocSidebarOpen(storedDoc === "1");
    const storedAutoOpen = window.localStorage.getItem(OUTPUT_AUTO_OPEN_STORAGE_KEY);
    if (storedAutoOpen !== null) setOutputAutoOpen(storedAutoOpen !== "0");
    setPrefsLoaded(true);
  }, []);

  // 读到旧值之前不写回，避免把上次的 "1" 先覆盖成默认的 "0"。
  useEffect(() => {
    if (!prefsLoaded) return;
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarOpen ? "1" : "0");
  }, [sidebarOpen, prefsLoaded]);

  // 路由里的会话 id 优先。`/c/new` 首条消息落库后 replaceState 会被 Next 15
  // 同步进 usePathname（pathname 变成 /c/<id>），这里的 pathId 直接命中真实
  // 会话；页面组件本身仍是 /c/new 那棵（React props 不变），所以还需要页面
  // 通过 setActiveConversationId 回报的 id 作为兜底。
  const pathId =
    pathname === "/c/new"
      ? null
      : pathname.startsWith("/c/")
        ? pathname.slice(3)
        : null;
  const activeId = pathId ?? reportedId;

  // 切换会话时清掉上一段对话的产出选中态，避免右栏残留旧文档预览。
  useEffect(() => {
    setOutputDocId(null);
  }, [activeId]);

  const toggleSidebar = useCallback(() => setSidebarOpen((prev) => !prev), []);
  const openMobileSidebar = useCallback(() => setMobileSidebarOpen(true), []);
  const closeMobileSidebar = useCallback(() => setMobileSidebarOpen(false), []);

  const changeDocSidebarTab = useCallback((tab: DocSidebarTab) => {
    setDocSidebarTab(tab);
    if (tab === "outputs") setHasNewOutput(false);
  }, []);

  const changeOutputDocId = useCallback((id: string | null) => {
    setOutputDocId(id);
    if (id) setHasNewOutput(false);
  }, []);

  /**
   * 展开右栏：用户显式点开才写回本地展开偏好（自动弹出走另一条不落偏好的路径）。
   */
  const openDocSidebar = useCallback(
    (tab?: DocSidebarTab) => {
      if (tab) changeDocSidebarTab(tab);
      setDocSidebarOpen(true);
      try {
        window.localStorage.setItem(DOC_SIDEBAR_STORAGE_KEY, "1");
      } catch {
        // 本地存储不可用只影响偏好记忆，不阻断展开。
      }
    },
    [changeDocSidebarTab],
  );

  const closeDocSidebar = useCallback(() => {
    setDocSidebarOpen(false);
    try {
      window.localStorage.setItem(DOC_SIDEBAR_STORAGE_KEY, "0");
    } catch {
      // 同上：偏好写失败不阻断收起。
    }
  }, []);

  const openMobileDocSidebar = useCallback(
    (tab?: DocSidebarTab) => {
      if (tab) changeDocSidebarTab(tab);
      setMobileDocSidebarOpen(true);
    },
    [changeDocSidebarTab],
  );
  const closeMobileDocSidebar = useCallback(() => setMobileDocSidebarOpen(false), []);

  const changeOutputAutoOpen = useCallback((enabled: boolean) => {
    setOutputAutoOpen(enabled);
    try {
      window.localStorage.setItem(OUTPUT_AUTO_OPEN_STORAGE_KEY, enabled ? "1" : "0");
    } catch {
      // 偏好写失败只影响下次进入时的默认值。
    }
  }, []);

  const docSidebarView = useMemo<DocSidebarViewProps>(
    () => ({
      tab: docSidebarTab,
      onTabChange: changeDocSidebarTab,
      outputDocId,
      onOutputDocChange: changeOutputDocId,
      hasNewOutput,
      outputAutoOpen,
      onOutputAutoOpenChange: changeOutputAutoOpen,
    }),
    [
      docSidebarTab,
      changeDocSidebarTab,
      outputDocId,
      changeOutputDocId,
      hasNewOutput,
      outputAutoOpen,
      changeOutputAutoOpen,
    ],
  );

  const value = useMemo<ChatWorkspaceValue>(
    () => ({
      sidebarOpen,
      toggleSidebar,
      openMobileSidebar,
      docSidebarOpen,
      openDocSidebar,
      closeDocSidebar,
      openMobileDocSidebar,
      docSidebarView,
      setActiveConversationId: setReportedId,
      setPending,
      conversationSources,
      setConversationSources,
    }),
    [
      sidebarOpen,
      toggleSidebar,
      openMobileSidebar,
      docSidebarOpen,
      openDocSidebar,
      closeDocSidebar,
      openMobileDocSidebar,
      docSidebarView,
      conversationSources,
    ],
  );

  return (
    <ChatWorkspaceContext.Provider value={value}>
      <div className="flex h-full min-h-0">
        <ChatSidebar
          open={sidebarOpen}
          mobileOpen={mobileSidebarOpen}
          activeId={activeId}
          pending={pending}
          onCloseMobile={closeMobileSidebar}
        />

        {/* Qoder 式圆角主面板：中间对话区与右侧文档栏共用一张圆角卡片，
            四周留出少量画布边距，两区之间只用卡片内部细线分隔。 */}
        <div className="flex min-w-0 flex-1 p-1.5 sm:p-2">
          <div className="flex min-w-0 flex-1 overflow-hidden rounded-2xl border border-foreground/[0.08] bg-card shadow-panel">
            <div className="relative flex min-w-0 flex-1 flex-col">{children}</div>

            <ChatDocSidebar
              open={docSidebarOpen}
              mobileOpen={mobileDocSidebarOpen}
              conversationId={activeId}
              sources={conversationSources}
              view={docSidebarView}
              onCloseMobile={closeMobileDocSidebar}
              onCollapse={closeDocSidebar}
            />
          </div>
        </div>
      </div>
    </ChatWorkspaceContext.Provider>
  );
}
