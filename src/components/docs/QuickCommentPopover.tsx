"use client";

import { InlineCommentComposer } from "./InlineCommentComposer";

/**
 * 块旁快捷评论浮层（§5.1 飞书/语雀形态）：点悬停块的 💬，在块旁就地弹出
 * 输入浮层，发表后评论直接带上锚点——不用每次跳到页面底部的评论面板。
 * 面板仍保留为"看全部评论"的入口（顶栏按钮）。
 *
 * 动画复用全局 `panel-pop`；输入 UI 复用 `InlineCommentComposer`。
 */
export function QuickCommentPopover({
  top,
  seq,
  hint,
  mentionOptions,
  onPost,
  onClose,
}: {
  /** wrapper 相对的块顶位置（与悬停 💬 按钮同一坐标系）。 */
  top: number;
  /** 锚定的块 seq；对位失败为 null（整篇评论），浮层里如实显示。 */
  seq: number | null;
  /** 展示位置线索（发表块的归一化文本）：旁注行挂回这一块用。 */
  hint?: string;
  mentionOptions: Array<{ id: string; label: string }>;
  /**
   * 发表（DocEditor 提供：POST 评论 + 刷新面板数据源）。锚点三元组 +
   * hint 在调用方拼装——浮层只管 UI。抛错时浮层保留并显示错误。
   */
  onPost: (
    body: string,
    mentions: string[],
    seq: number | null,
    hint?: string,
  ) => Promise<void>;
  onClose: () => void;
}) {
  return (
    <InlineCommentComposer
      placement={{ mode: "absolute", top }}
      anchor={{ label: seq !== null ? `锚定到第 ${seq + 1} 块` : null }}
      mentionOptions={mentionOptions}
      onSubmit={(body, mentions) => onPost(body, mentions, seq, hint)}
      onClose={onClose}
    />
  );
}
