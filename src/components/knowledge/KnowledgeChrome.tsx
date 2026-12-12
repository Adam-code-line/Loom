import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";

import { RailMenuButton } from "@/components/layout/RailMenuButton";

import { KnowledgeLensSwitch } from "./KnowledgeLensSwitch";

export interface KnowledgeCrumb {
  label: string;
  href?: string;
}

/**
 * 知识区统一顶栏：面包屑 + 镜头切换 + 页面动作。
 *
 * 三个镜头（浏览 / 列表 / 关系）与阅读页共用同一套高度、间距、字体与动作位；
 * 差异只来自面包屑与 actions，不再让每个页面各自拼一个标题头。
 *
 * 面包屑表达「我在知识区的哪个位置」，镜头切换回答「换哪种镜头」，
 * 两者都不新增一级导航。
 */
export function KnowledgeChrome({
  breadcrumb,
  actions,
  meta,
  maxWidth = "max-w-[1440px]",
}: {
  breadcrumb: KnowledgeCrumb[];
  actions?: ReactNode;
  /** 标题旁的即时信息（主题数 / 结果数 / 草稿徽章）。 */
  meta?: ReactNode;
  maxWidth?: string;
}) {
  return (
    <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08] print:hidden">
      {/* pr-16：给右上角固定通知铃铛（fixed right-6 + size-8 ≈ 占右缘 56px）让出空间，
          避免右槽镜头切换/动作被铃铛遮挡或拦截点击。 */}
      <div className={`mx-auto flex h-14 ${maxWidth} items-center justify-between gap-3 px-4 pr-16`}>
        <div className="flex min-w-0 items-center gap-2">
          <RailMenuButton />
          <nav aria-label="面包屑" className="flex min-w-0 items-center gap-1 text-sm">
            {breadcrumb.map((crumb, index) => {
              const last = index === breadcrumb.length - 1;
              return (
                <span key={`${crumb.label}-${index}`} className="flex min-w-0 items-center gap-1">
                  {index > 0 ? (
                    <ChevronRight className="size-3 shrink-0 text-muted-foreground/60" aria-hidden />
                  ) : null}
                  {crumb.href && !last ? (
                    <Link
                      href={crumb.href}
                      className="truncate text-muted-foreground transition hover:text-foreground"
                    >
                      {crumb.label}
                    </Link>
                  ) : (
                    <span
                      className={`truncate ${last ? "font-medium text-foreground" : "text-muted-foreground"}`}
                      aria-current={last ? "page" : undefined}
                    >
                      {crumb.label}
                    </span>
                  )}
                </span>
              );
            })}
          </nav>
          {meta}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <KnowledgeLensSwitch />
          {actions}
        </div>
      </div>
    </header>
  );
}
