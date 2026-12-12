"use client";

import { MessageSquare, X } from "lucide-react";

import type { CommentAnchorDraft } from "@/lib/documents/comment-anchor";

import { DocComments, type DocCommentsData } from "./DocComments";
import { DocRailTabs } from "./DocRailTabs";

/**
 * 文档右栏（xl 常驻）与窄屏抽屉的共用外壳。
 *
 * 大纲已迁到阅读左栏（docs/04-知识区与Wiki/知识区三视图统一方案.md §5.6），右栏只承载
 * 评论与「本页信息」两态：xl 用栏头的统一切换键（`DocRailTabs`）互切，
 * 窄屏抽屉只有评论，保留关闭键。
 * 断点纪律沿用评论的既有实现：**按断点只挂载一套**（DocEditor 的 isXl
 * 判别），不靠 CSS 藏内容——Radix 遮罩不会继承 `xl:hidden`。
 */
export function DocRail({
  variant,
  onClose,
  onShowInfo,
  unread = 0,
  commentProps,
}: {
  /** rail = xl 右侧常驻；drawer = 窄屏右侧抽屉。 */
  variant: "rail" | "drawer";
  onClose: () => void;
  /** 切回「本页信息」页签（仅 rail 变体有；抽屉里没有信息态）。 */
  onShowInfo?: () => void;
  /** 未读评论数（C2）：栏头徽标优先展示它。 */
  unread?: number;
  /** 评论面需要的全部数据与回调（原样透传给 DocComments）。 */
  commentProps: {
    docId: string;
    canEdit: boolean;
    canComment: boolean;
    spanKinds: string[];
    currentHashes: string[];
    spanRaws: string[];
    draftAnchor: CommentAnchorDraft | null;
    onDraftAnchorConsumed: () => void;
    data: DocCommentsData;
    onLocate?: (commentId: string) => void;
  };
}) {
  const unresolved = commentProps.data.items.filter((item) => !item.resolved).length;

  const shell =
    variant === "drawer"
      ? "flex h-full min-h-0 flex-col bg-card"
      : "flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-foreground/[0.08] bg-card/60 print:hidden";

  return (
    <section className={shell} aria-label="文档评论">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-foreground/[0.06] px-2">
        {variant === "rail" && onShowInfo ? (
          <DocRailTabs
            value="comments"
            unresolved={unresolved}
            unread={unread}
            onChange={(tab) => {
              if (tab === "info") onShowInfo();
            }}
          />
        ) : (
          <span className="flex items-center gap-1.5 px-1 text-2xs font-medium text-foreground">
            <MessageSquare className="size-3 text-brand" aria-hidden />
            评论
            {unresolved > 0 ? (
              <span className="rounded-full bg-brand/15 px-1 text-3xs text-foreground">
                {unresolved}
              </span>
            ) : null}
          </span>
        )}
        {variant === "drawer" ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭评论"
            title="关闭"
            className="shrink-0 rounded p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <DocComments {...commentProps} variant={variant} embedded />
      </div>
    </section>
  );
}
