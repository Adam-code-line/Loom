import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 知识区统一外壳（知识库 / 全部文档 / 图谱共用）。
 *
 * 统一容器宽度（1440）、左右栏宽度（208 / 288）与断点：
 * - ≥1280px：左导航常驻；有右栏时三栏，无右栏时两栏；
 * - 1024–1279px：左导航收进侧栏自带的折叠导航，右栏保留；
 * - <1024px：单栏，折叠导航在内容之上。
 *
 * `fill` 变体给图谱：不出现整页滚动，中栏撑满视口剩余高度。
 */
export function KnowledgeShell({
  spaceTabs,
  sidebar,
  rail,
  fill = false,
  children,
}: {
  /** 空间 Tab；只有知识库语境传，全部文档 / 图谱不传。 */
  spaceTabs?: ReactNode;
  /** 左侧知识导航（含 <1280px 的折叠导航）。 */
  sidebar: ReactNode;
  /** 右侧信息栏；图谱与文章页不传。 */
  rail?: ReactNode;
  /** 撑满视口高度（图谱画布）。 */
  fill?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {spaceTabs}
      <main
        className={cn(
          "mx-auto w-full max-w-[1440px] px-4 print:max-w-none print:px-0 print:pb-0",
          fill ? "flex min-h-0 flex-1 flex-col pb-0 pt-3" : "pb-12 pt-4",
        )}
        style={
          {
            "--knowledge-sticky-top": spaceTabs ? "122px" : fill ? "69px" : "73px",
          } as CSSProperties
        }
      >
        <div
          className={cn(
            "gap-6 print:block",
            fill
              ? "flex min-h-0 flex-1 flex-col xl:flex-row"
              : rail
                ? "grid lg:grid-cols-[minmax(0,1fr)_288px] xl:grid-cols-[208px_minmax(0,1fr)_288px]"
                : "grid xl:grid-cols-[208px_minmax(0,1fr)]",
          )}
        >
          <div className="col-span-full min-w-0 shrink-0 self-start print:hidden xl:col-span-1 xl:w-[208px]">{sidebar}</div>
          <div className={cn("min-w-0", fill && "flex min-h-0 flex-1 flex-col")}>
            {children}
          </div>
          {rail ? <div className="min-w-0">{rail}</div> : null}
        </div>
      </main>
    </>
  );
}
