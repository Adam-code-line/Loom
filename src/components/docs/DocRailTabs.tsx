"use client";

import { Info, MessageSquare } from "lucide-react";

/** 右栏的两态：评论流 / 本页信息。 */
export type DocRailTab = "comments" | "info";

/**
 * 右栏栏头的统一切换键（xl）。
 *
 * 此前两条路不对称：进评论要点栏头右侧的「评论」，退回信息要点评论栏的
 * 「×」——同一个动作两个控件、两个位置。现在收成一个分段键，评论 / 信息
 * 各占一半，点哪边切哪边；`×` 只在窄屏抽屉里保留（抽屉需要关闭）。
 */
export function DocRailTabs({
  value,
  unresolved,
  unread,
  onChange,
}: {
  value: DocRailTab;
  /** 未解决评论数（关着时也知道还有多少活）。 */
  unresolved: number;
  /** 未读评论数：优先于未解决数展示。 */
  unread: number;
  onChange: (tab: DocRailTab) => void;
}) {
  return (
    <div
      role="group"
      aria-label="右栏内容"
      className="flex items-center gap-0.5 rounded-lg border border-foreground/12 bg-background/60 p-0.5"
    >
      <button
        type="button"
        aria-pressed={value === "comments"}
        onClick={() => onChange("comments")}
        title={unread > 0 ? `评论（${unread} 条未读）` : "文档评论"}
        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs font-medium transition ${
          value === "comments"
            ? "bg-card text-foreground shadow-panel"
            : "text-muted-foreground hover:text-foreground"
        }`}
      >
        <MessageSquare className="size-3" />
        评论
        {unread > 0 ? (
          <span className="rounded-full bg-brand px-1 text-3xs font-semibold text-brand-foreground">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : unresolved > 0 ? (
          <span className="rounded-full bg-brand/15 px-1 text-3xs text-foreground">
            {unresolved}
          </span>
        ) : null}
      </button>
      <button
        type="button"
        aria-pressed={value === "info"}
        onClick={() => onChange("info")}
        title="本页信息"
        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs font-medium transition ${
          value === "info"
            ? "bg-card text-foreground shadow-panel"
            : "text-muted-foreground hover:text-foreground"
        }`}
      >
        <Info className="size-3" />
        信息
      </button>
    </div>
  );
}
