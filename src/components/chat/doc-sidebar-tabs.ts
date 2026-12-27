import { FileText, Images, Layers, Sparkles, type LucideIcon } from "lucide-react";

/**
 * 对话右栏的四个 Tab（唯一配置源）：右栏头部与折叠态悬浮 tab 共用同一份
 * 值 / 文案 / 图标，避免两处各写一套映射（B5）。
 */
export type DocSidebarTab = "docs" | "images" | "outputs" | "context";

export interface DocSidebarTabItem {
  value: DocSidebarTab;
  label: string;
  /** hover 提示：说明这个 Tab 看什么。 */
  title: string;
  icon: LucideIcon;
}

export const DOC_SIDEBAR_TABS: readonly DocSidebarTabItem[] = [
  { value: "docs", label: "我的文档", title: "查看我的全部文档", icon: FileText },
  {
    value: "images",
    label: "图片",
    title: "浏览知识库图片，并引入对话",
    icon: Images,
  },
  { value: "outputs", label: "产出", title: "本对话产出的文档", icon: Sparkles },
  { value: "context", label: "上下文", title: "后台任务与对话来源", icon: Layers },
];

/** 右栏受控视图状态：由 ChatWorkspace 持有，侧栏与悬浮 tab 都通过它驱动。 */
export interface DocSidebarViewProps {
  tab: DocSidebarTab;
  onTabChange: (tab: DocSidebarTab) => void;
  /** 产出 Tab 当前预览的文档 id（null = 列表）。 */
  outputDocId: string | null;
  onOutputDocChange: (id: string | null) => void;
  /** 产出 Tab 当前预览的待签收提案 id（与文档预览互斥）。 */
  outputProposalId: string | null;
  onOutputProposalChange: (id: string | null) => void;
  /** 产出 Tab 当前预览的改动条目（存提案 id，与文档 / 提案预览互斥）。 */
  outputChangeId: string | null;
  onOutputChangeChange: (proposalId: string | null) => void;
  /** 有新产出但尚未查看：产出 Tab / 悬浮 tab 上显示红点。 */
  hasNewOutput: boolean;
  /** 本轮新产生、尚未点开过的产出 docId（列表行标「新」点）。 */
  newOutputIds: readonly string[];
  /** 新产出是否自动在右栏打开（本地偏好）。 */
  outputAutoOpen: boolean;
  onOutputAutoOpenChange: (enabled: boolean) => void;
}
