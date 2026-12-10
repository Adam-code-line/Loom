import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 知识区统一外壳（知识库 / 全部文档共用）。
 *
 * 统一容器宽度（1440）、左右栏宽度（208 / 288）与断点：
 * - ≥1280px：左导航常驻；有右栏时三栏，无右栏时两栏；
 * - 1024–1279px：左导航收进侧栏自带的折叠导航，右栏保留；
 * - <1024px：单栏，折叠导航在内容之上。
 *
 * 空间不再占顶部一整行 Tab：顶栏由 `KnowledgeChrome` 提供，外壳只从
 * 顶栏下方开始排版，吸顶位置因此固定（不再随 Tab 有无变化）。
 */
export function KnowledgeShell({
  sidebar,
  rail,
  fill = false,
  children,
}: {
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
      <main
        className={cn(
          "mx-auto w-full max-w-[1440px] px-4 print:max-w-none print:px-0 print:pb-0",
          fill ? "flex min-h-0 flex-1 flex-col pb-0 pt-3" : "pb-12 pt-4",
        )}
        style={
          {
            "--knowledge-sticky-top": fill ? "69px" : "73px",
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
          {rail ? <div className="min-w-0 lg:w-[288px]">{rail}</div> : null}
        </div>
      </main>
    </>
  );
}
