"use client";

import { createContext, useContext } from "react";

import type { PendingConversation } from "./SidebarContent";

/**
 * 聊天工作台（`/c/*` 布局）与对话页之间的共享状态。
 *
 * 为什么需要这一层：`/c/<id1>` → `/c/<id2>` 是动态段参数变化，Next 的
 * segment state key 会变，**页面组件会被重建**。左右侧栏必须挂在 `/c` layout
 * 上才不会跟着重挂，但侧栏又需要页面里的"当前会话 / 正在发起的新会话"信息，
 * 所以通过这个 context 由页面向上回报。
 */
export interface ChatWorkspaceValue {
  /** 桌面端左侧历史栏是否展开。 */
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  openMobileSidebar: () => void;
  /** 桌面端右侧文档栏是否展开。 */
  docSidebarOpen: boolean;
  openDocSidebar: () => void;
  closeDocSidebar: () => void;
  openMobileDocSidebar: () => void;
  /** 当前会话 id：`/c/new` 首条消息落库后由页面回报（replaceState 不走路由）。 */
  setActiveConversationId: (id: string | null) => void;
  /** 左栏顶部的新会话占位行。 */
  setPending: (pending: PendingConversation | null) => void;
}

export const ChatWorkspaceContext = createContext<ChatWorkspaceValue | null>(null);

export function useChatWorkspace(): ChatWorkspaceValue {
  const value = useContext(ChatWorkspaceContext);
  if (!value) {
    throw new Error("useChatWorkspace 必须在 ChatWorkspace 内使用");
  }
  return value;
}
