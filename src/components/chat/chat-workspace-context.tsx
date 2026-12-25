"use client";

import { createContext, useContext } from "react";

import type { ConversationSource } from "@/lib/chat/conversation-sources";
import type { OutputRevealInput } from "@/lib/chat/output-reveal";

import type { PendingConversation } from "./SidebarContent";
import type { DocSidebarTab, DocSidebarViewProps } from "./doc-sidebar-tabs";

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
  /** 展开右栏；传 tab 时直接切到对应 Tab（悬浮 tab 入口）。 */
  openDocSidebar: (tab?: DocSidebarTab) => void;
  closeDocSidebar: () => void;
  openMobileDocSidebar: (tab?: DocSidebarTab) => void;
  /** 右栏受控视图（Tab / 产出选中 / 自动打开偏好 / 新产出红点）。 */
  docSidebarView: DocSidebarViewProps;
  /**
   * 展示当前会话的新产出：桌面展开右栏到「产出」并预览；窄屏弹提示条 + 红点；
   * 按 docId 去重（同一文档只自动提示一次），不抢输入焦点。
   */
  revealOutput: (input: OutputRevealInput) => void;
  /**
   * 在右栏「产出」打开一篇**待签收提案**（未转正的文档）：
   * 桌面展开右栏并预览；窄屏打开抽屉。供提案卡「在右栏查看」与自动弹出共用。
   */
  openProposal: (proposalId: string) => void;
  /** 当前会话 id：`/c/new` 首条消息落库后由页面回报（replaceState 不走路由）。 */
  setActiveConversationId: (id: string | null) => void;
  /** 左栏顶部的新会话占位行。 */
  setPending: (pending: PendingConversation | null) => void;
  /** 当前对话的来源（图片 / 文件 / 链接）：由实时消息派生，含未落库的新对话。 */
  conversationSources: ConversationSource[];
  setConversationSources: (sources: ConversationSource[]) => void;
}

export const ChatWorkspaceContext = createContext<ChatWorkspaceValue | null>(null);

export function useChatWorkspace(): ChatWorkspaceValue {
  const value = useContext(ChatWorkspaceContext);
  if (!value) {
    throw new Error("useChatWorkspace 必须在 ChatWorkspace 内使用");
  }
  return value;
}

/**
 * 可选读取工作台上下文：允许独立挂载的组件（如任务卡单测、分享预览）
 * 在没有 ChatWorkspace 包裹时正常渲染，只是拿不到右栏联动能力。
 */
export function useOptionalChatWorkspace(): ChatWorkspaceValue | null {
  return useContext(ChatWorkspaceContext);
}
