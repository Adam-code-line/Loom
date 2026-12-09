"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { PanelLeft } from "lucide-react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { OutlineItem } from "@/lib/documents/outline";
import type { ReaderNav } from "@/lib/documents/reader-nav";

import { ReaderContext, type ReaderTab } from "./ReaderContext";
import { ReaderSidebar } from "./ReaderSidebar";

/**
 * 阅读镜头外壳：常驻左栏（目录 / 同空间 / 关系）+ 正文。
 *
 * 左栏数据有两个来源：同空间导航来自服务端，目录由正文在客户端派生。
 * DocEditor 通过 `ReaderContext` 把大纲发布到这里，右栏因此可以彻底
 * 回到「评论旁注」这一件事。
 *
 * ≥1280px 左栏常驻；更窄时收进导航抽屉（工具条「大纲」也能打开）。
 * 顶栏吸顶高度 73px = 56px 头部 + 1px 边框 + 16px 上内边距。
 */
export function ReaderFrame({
  docId,
  nav,
  children,
}: {
  docId: string;
  nav: ReaderNav;
  children: ReactNode;
}) {
  const [outline, setOutline] = useState<{ items: OutlineItem[]; signature: string }>({
    items: [],
    signature: "",
  });
  const [tab, setTab] = useState<ReaderTab>("outline");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isWide, setIsWide] = useState(true);

  // 换文档时先清空上一份大纲，避免读到上一篇的目录；Tab 偏好保留。
  useEffect(() => {
    setOutline({ items: [], signature: "" });
  }, [docId]);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 1280px)");
    const update = () => setIsWide(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const publishOutline = useCallback((items: OutlineItem[], signature: string) => {
    // 标题结构没变就不更新：正文普通击键不应让左栏重渲染。
    setOutline((prev) => (prev.signature === signature ? prev : { items, signature }));
  }, []);

  const focusOutline = useCallback(() => {
    setTab("outline");
    setMobileOpen((open) => (isWide ? open : true));
  }, [isWide]);

  const value = useMemo(
    () => ({
      docId,
      nav,
      outline: outline.items,
      outlineSignature: outline.signature,
      publishOutline,
      tab,
      setTab,
      focusOutline,
    }),
    [docId, nav, outline, publishOutline, tab, focusOutline],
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
        <aside className="hidden w-[248px] shrink-0 xl:block print:hidden">
          <div className="sticky top-[73px] max-h-[calc(100dvh_-_73px_-_1rem)] overflow-y-auto overscroll-contain pb-6 pr-1 [scrollbar-gutter:stable]">
            <ReaderSidebar />
          </div>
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
