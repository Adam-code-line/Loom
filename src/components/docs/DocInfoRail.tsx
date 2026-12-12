"use client";

import { Info } from "lucide-react";
import type { ReactNode } from "react";

import { DocRailTabs } from "./DocRailTabs";

/**
 * 右侧常驻信息栏（xl 且右栏停在「信息」页签时）。
 *
 * 之前 `DocEditor` 恒定预留 18rem 沟槽却只在评论展开时才有内容：收起后
 * 正文右侧空出一大块，和上方信息带的右边界差出 288px。现在这条沟槽
 * 始终有主——栏头是评论 / 信息统一切换键，信息页显示元信息卡，评论页
 * 显示评论流，正文宽度不变、切换不跳。
 */
export function DocInfoRail({
  children,
  unresolved,
  unread,
  onShowComments,
}: {
  /** 本页信息本体（元信息卡），由页面注入。 */
  children: ReactNode;
  /** 未解决评论数：空态下也让人知道有没有活要接。 */
  unresolved: number;
  /** 未读评论数（C2）：优先于未解决数展示。 */
  unread: number;
  /** 切到评论页签；没有评论能力时传 undefined，栏头退化为静态标题。 */
  onShowComments?: () => void;
}) {
  return (
    <section
      aria-label="本页信息"
      className="rail-in flex max-h-[calc(100dvh-var(--doc-rail-top,5rem)-1.5rem)] min-h-0 flex-col overflow-hidden rounded-xl border border-foreground/[0.08] bg-card/60 print:hidden"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-foreground/[0.06] px-2">
        {onShowComments ? (
          <DocRailTabs
            value="info"
            unresolved={unresolved}
            unread={unread}
            onChange={(tab) => {
              if (tab === "comments") onShowComments();
            }}
          />
        ) : (
          <span className="flex items-center gap-1.5 px-1 text-2xs font-medium text-foreground">
            <Info className="size-3 text-brand" aria-hidden />
            本页信息
          </span>
        )}
      </div>

      {/* 信息自己滚：栏头始终可见。 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">{children}</div>
    </section>
  );
}
