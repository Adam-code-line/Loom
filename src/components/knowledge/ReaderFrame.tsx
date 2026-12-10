"use client";

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { PanelLeft } from "lucide-react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { ReaderTree } from "@/lib/documents/reader-tree";
import type { ReaderNav } from "@/lib/documents/reader-nav";

import { ReaderContext, type ReaderTab } from "./ReaderContext";
import { ReaderSidebar } from "./ReaderSidebar";
import { useReaderOutlineFocusRequest } from "./reader-outline";

/**
 * 阅读镜头外壳：常驻左栏（目录 / 同空间 / 关系）+ 正文。
 *
 * 左栏数据有两个来源：同空间导航来自服务端，目录由正文在客户端派生。
 * 大纲走模块级 store（`reader-outline.ts`）而不是 Context：DocEditor 位于
 * 服务端渲染的 children 里，store 不依赖组件树边界，发布一定可达。
 *
 * ≥1280px 左栏常驻；更窄时收进导航抽屉（工具条「大纲」也能打开）。
 * 顶栏吸顶高度 73px = 56px 头部 + 1px 边框 + 16px 上内边距。
 */
export function ReaderFrame({
  docId,
  nav,
  tree,
  children,
}: {
  docId: string;
  nav: ReaderNav;
  tree?: ReaderTree;
  children: ReactNode;
}) {
  const [tab, setTab] = useState<ReaderTab>("outline");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isWide, setIsWide] = useState(true);
  const focusRequest = useReaderOutlineFocusRequest();

  useEffect(() => {
    const query = window.matchMedia("(min-width: 1280px)");
    const update = () => setIsWide(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  // 工具条「大纲」：切到目录；窄屏同时打开导航抽屉（桌面左栏本来就常驻）。
  useEffect(() => {
    if (focusRequest === 0) return;
    setTab("outline");
    if (!window.matchMedia("(min-width: 1280px)").matches) setMobileOpen(true);
  }, [focusRequest]);

  const value = useMemo(
    () => ({
      docId,
      nav,
      tree,
      tab,
      setTab,
    }),
    [docId, nav, tree, tab],
  );

  return (
    <ReaderContext.Provider value={value}>
      <main
        className="mx-auto flex w-full max-w-[1440px] gap-6 px-4 pb-12 pt-4 print:block print:max-w-none print:px-0"
        style={
          {
            "--doc-sticky-top": "73px",
            "--doc-rail-top": "73px",
          } as CSSProperties
        }
      >
        {/* 与知识库左栏同款：sticky 挂在 aside 自己身上，单一滚动区放在
            ReaderSidebar 内部。原来“外层 sticky + max-h + overflow”再套
            内层滚动，两层滚动叠在一起会造成滚动时轻微抖动。 */}
        <aside className="hidden w-[248px] shrink-0 self-start xl:sticky xl:top-[73px] xl:flex xl:max-h-[calc(100dvh_-_73px_-_1rem)] xl:flex-col print:hidden">
          <ReaderSidebar />
        </aside>

        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="mb-3 inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 bg-card px-2.5 py-1.5 text-2xs font-medium text-muted-foreground shadow-panel transition hover:text-foreground xl:hidden print:hidden"
          >
            <PanelLeft className="size-3.5" aria-hidden />
            目录与文档导航
          </button>
          <div className="mx-auto w-full max-w-5xl">{children}</div>
        </div>
      </main>

      {!isWide ? (
        <Dialog open={mobileOpen} onOpenChange={setMobileOpen}>
          <DialogContent
            hideClose
            aria-label="文档导航"
            className="left-0 top-0 flex h-full w-80 max-w-[85vw] translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-y-0 border-l-0 p-0 data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left"
          >
            <DialogTitle className="sr-only">文档导航</DialogTitle>
            <div className="min-h-0 flex-1 overflow-hidden p-3">
              <ReaderSidebar onNavigate={() => setMobileOpen(false)} />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </ReaderContext.Provider>
  );
}
