import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 知识区统一右信息栏。
 *
 * 只用一套吸顶位置、宽度与卡片样式；宽度由 KnowledgeShell 的 288px 列控制。
 * ≥1024px 吸顶并独立滚动，更窄时跟随文档流排在正文之后。
 */
export function KnowledgeRail({ children }: { children: ReactNode }) {
  return (
    <aside className="min-w-0 self-start print:hidden lg:sticky lg:top-[var(--knowledge-sticky-top,122px)] lg:flex lg:max-h-[calc(100dvh_-_var(--knowledge-sticky-top,122px))] lg:flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain scrollbar-hidden">
        {children}
      </div>
    </aside>
  );
}

export function KnowledgeRailSection({
  title,
  icon,
  className,
  id,
  children,
}: {
  title: string;
  icon: ReactNode;
  className?: string;
  /** 锚点 id：左栏快捷组从其他页面跳回本区块时定位用。 */
  id?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={cn(
        "rise-in scroll-mt-24 rounded-xl border border-foreground/10 bg-card/70 p-3.5 shadow-panel",
        className,
      )}
    >
      <h2 className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
        {icon}
        {title}
      </h2>
      <div className="mt-2.5">{children}</div>
    </section>
  );
}

/** 右栏两列数据行：label 在左、数值在右。 */
export function KnowledgeFact({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 rounded-lg bg-secondary/40 px-2 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums text-foreground">{value}</dd>
    </div>
  );
}
