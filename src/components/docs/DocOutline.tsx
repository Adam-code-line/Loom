"use client";

import { useEffect, useRef, useState } from "react";
import { ListTree } from "lucide-react";

import type { OutlineItem } from "@/lib/documents/outline";

import {
  headingElements,
  readingLineOffset,
  scrollableAncestor,
  scrollToHeading,
} from "./block-scroll";

/**
 * 文档大纲（D1）：从 markdown 标题派生的平铺导航。
 *
 * 三件事各自独立，互不耦合：
 *   1. 列表本身是纯数据（`buildOutline` 在 DocEditor 里算好传进来）；
 *   2. 点击 = `scrollToHeading(index)`：标题停在阅读线上并轻闪；
 *   3. 当前章节按滚动位置判定——**最后一个越过阅读线的标题**，只改高亮不抢焦点。
 *
 * 为什么不用 IntersectionObserver：它的回调只带"本次变化的条目"，当标题
 * 间距很短、多个标题同时落在观察带里时，"取第一个可见"会变成"谁刚进入
 * 观察带底部谁高亮"，导致高亮提前跳、上下滚动来回跳。按滚动位置取
 * "最后一个越过阅读线"则是确定性的：向下只推进、向上只回退。
 *
 * 为什么观察器要自己重建：BlockNote 是惰性 chunk，左栏可能先挂载、
 * 标题 DOM 后到；正文编辑也会替换 heading 节点。这里用 MutationObserver
 * 监听新增/删除，防抖后重新取标题并重算一次（不按每次击键重排）。
 */
export function DocOutline({
  items,
  signature,
}: {
  items: OutlineItem[];
  /** 标题结构指纹：标题增删改时变化，驱动滚动监听重建。 */
  signature: string;
}) {
  const [active, setActive] = useState(0);
  /** 点击目录后的平滑滚动期间先不抢高亮，等滚动停下再按阅读线校准。 */
  const suppressRef = useRef(false);

  useEffect(() => {
    if (items.length === 0) {
      setActive(0);
      return;
    }

    let els: HTMLElement[] = [];
    let frame = 0;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let mutationTimer: ReturnType<typeof setTimeout> | null = null;

    // 阅读页的滚动容器是 AppShell 右侧内容列；找不到时退回 window。
    const scroller = scrollableAncestor(
      document.querySelector(".blocknote-doc") ?? document.querySelector("main"),
    );
    const target: HTMLElement | Window = scroller ?? window;

    /** 文档读到底部时，最后一节可能永远越不过阅读线：直接兜底。 */
    const atBottom = () => {
      if (scroller) {
        // 正文没撑出滚动条时不算"到底"，否则首屏就会点亮最后一个标题。
        if (scroller.scrollHeight <= scroller.clientHeight + 4) return false;
        return scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
      }
      const doc = document.documentElement;
      if (doc.scrollHeight <= window.innerHeight + 4) return false;
      return window.scrollY + window.innerHeight >= doc.scrollHeight - 4;
    };

    const compute = () => {
      frame = 0;
      if (suppressRef.current || els.length === 0) return;
      const line =
        readingLineOffset() + (scroller ? scroller.getBoundingClientRect().top : 0);
      let next = 0;
      for (let i = 0; i < els.length; i += 1) {
        if (els[i].getBoundingClientRect().top <= line) next = i;
        else break;
      }
      if (atBottom()) next = els.length - 1;
      setActive(next);
    };

    const schedule = () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(compute);
    };

    const onScroll = () => {
      if (suppressRef.current) {
        // 程序化平滑滚动中：持续重置，静止 150ms 后再校准。
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
          suppressRef.current = false;
          schedule();
        }, 150);
        return;
      }
      schedule();
    };

    els = headingElements();
    compute();

    target.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", schedule);

    const root = document.querySelector(".blocknote-doc") ?? document.body;
    const mutation = new MutationObserver(() => {
      if (mutationTimer) clearTimeout(mutationTimer);
      // 编辑时 DOM 变动密集，防抖到 300ms 再重新取标题并重算。
      mutationTimer = setTimeout(() => {
        els = headingElements();
        schedule();
      }, 300);
    });
    mutation.observe(root, { childList: true, subtree: true });

    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (settleTimer) clearTimeout(settleTimer);
      if (mutationTimer) clearTimeout(mutationTimer);
      suppressRef.current = false;
      mutation.disconnect();
      target.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", schedule);
    };
  }, [items.length, signature]);

  /** 点击目录：先点亮目标，再让它停在阅读线上。 */
  const jump = (index: number) => {
    setActive(index);
    suppressRef.current = true;
    scrollToHeading(index);
  };

  return (
    <nav aria-label="文档大纲" className="text-xs">
      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <ListTree className="size-3 text-brand" />
        <span>大纲</span>
        <span className="text-muted-foreground/70">{items.length} 个标题</span>
      </div>

      {items.length === 0 ? (
        <p className="mt-3 text-2xs leading-relaxed text-muted-foreground">
          还没有标题。在正文里用 <code className="rounded bg-foreground/[0.06] px-1">#</code>{" "}
          或 <code className="rounded bg-foreground/[0.06] px-1">/</code> 菜单插入标题后，这里会自动生成大纲。
        </p>
      ) : (
        <ol className="mt-2 space-y-0.5">
          {items.map((item) => {
            const isActive = item.index === active;
            return (
              <li key={`${item.offset}-${item.text}`}>
                <button
                  type="button"
                  onClick={() => jump(item.index)}
                  aria-current={isActive ? "location" : undefined}
                  title={`跳到「${item.text}」`}
                  style={{ paddingLeft: `${0.5 + (item.level - 1) * 0.75}rem` }}
                  className={`block w-full truncate rounded-md py-1 pr-2 text-left transition ${
                    isActive
                      ? "bg-brand/10 font-medium text-foreground"
                      : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground"
                  }`}
                >
                  {item.text}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </nav>
  );
}
