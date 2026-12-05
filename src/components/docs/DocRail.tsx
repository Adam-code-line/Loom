"use client";

import { useId } from "react";
import { ListTree, MessageSquare, X } from "lucide-react";

import type { CommentAnchorDraft } from "@/lib/documents/comment-anchor";
import type { OutlineItem } from "@/lib/documents/outline";

import { DocComments, type DocCommentsData } from "./DocComments";
import { DocOutline } from "./DocOutline";

export type DocRailTab = "comments" | "outline";

/**
 * 文档右栏（xl 常驻）与窄屏抽屉的共用外壳（D1）。
 *
 * 评论与大纲共用一个 rail 几何：顶部 tab 切换，关闭按钮只有一个。
 * 这样窄屏不需要为大纲再开一套浮层，宽屏也不会并排出现两条侧栏。
 *
 * 断点纪律沿用评论的既有实现：**按断点只挂载一套**（DocEditor 的 isXl
 * 判别），不靠 CSS 藏内容——Radix 遮罩不会继承 `xl:hidden`。
 */
export function DocRail({
  variant,
  tab,
  onTabChange,
  onClose,
  outline,
  outlineSignature,
  commentProps,
}: {
  /** rail = xl 右侧常驻；drawer = 窄屏右侧抽屉。 */
  variant: "rail" | "drawer";
  tab: DocRailTab;
  onTabChange: (tab: DocRailTab) => void;
  onClose: () => void;
  outline: OutlineItem[];
  /** 标题结构指纹（标题增删改时变化，驱动大纲的当前章节跟随重建）。 */
  outlineSignature: string;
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
  const id = useId();
  const tabId = (name: DocRailTab) => `${id}-${name}-tab`;
  const panelId = (name: DocRailTab) => `${id}-${name}-panel`;

  const unresolved = commentProps.data.items.filter((item) => !item.resolved).length;

  const shell =
    variant === "drawer"
      ? "flex h-full min-h-0 flex-col bg-card"
      : "flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-foreground/[0.08] bg-card/60 print:hidden";

  return (
    <section className={shell} aria-label="文档侧栏">
      <div className="flex shrink-0 items-center gap-1 border-b border-foreground/[0.06] px-3 py-2">
        <div
          role="tablist"
          aria-label="文档侧栏视图"
          className="flex min-w-0 flex-1 items-center gap-0.5"
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            const next: DocRailTab = tab === "comments" ? "outline" : "comments";
            onTabChange(next);
            // tab 切换后焦点跟到新 tab 上（WAI-ARIA tabs 的方向键约定）。
            requestAnimationFrame(() => document.getElementById(tabId(next))?.focus());
          }}
        >
          <RailTab
            id={tabId("comments")}
            controls={panelId("comments")}
            active={tab === "comments"}
            onClick={() => onTabChange("comments")}
            icon={<MessageSquare className="size-3" />}
            label="评论"
            count={unresolved}
          />
          <RailTab
            id={tabId("outline")}
            controls={panelId("outline")}
            active={tab === "outline"}
            onClick={() => onTabChange("outline")}
            icon={<ListTree className="size-3" />}
            label="大纲"
            count={outline.length}
          />
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭侧栏"
          title="关闭"
          className="shrink-0 rounded p-1 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {tab === "comments" ? (
        <div
          id={panelId("comments")}
          role="tabpanel"
          aria-labelledby={tabId("comments")}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DocComments {...commentProps} variant={variant} embedded />
        </div>
      ) : (
        <div
          id={panelId("outline")}
          role="tabpanel"
          aria-labelledby={tabId("outline")}
          className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-2"
        >
          <DocOutline items={outline} signature={outlineSignature} />
        </div>
      )}
    </section>
  );
}

function RailTab({
  id,
  controls,
  active,
  onClick,
  icon,
  label,
  count,
}: {
  id: string;
  controls: string;
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  count: number;
}) {
  return (
    <button
      id={id}
      type="button"
      role="tab"
      aria-selected={active}
      aria-controls={controls}
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      className={`inline-flex min-w-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-2xs font-medium transition ${
        active
          ? "bg-brand/10 text-foreground"
          : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground"
      }`}
    >
      {icon}
      <span className="truncate">{label}</span>
      {count > 0 ? (
        <span className="rounded-full bg-brand/15 px-1 text-3xs text-foreground">{count}</span>
      ) : null}
    </button>
  );
}
