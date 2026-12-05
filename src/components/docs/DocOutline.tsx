"use client";

import { useEffect, useState } from "react";
import { ListTree } from "lucide-react";

import type { OutlineItem } from "@/lib/documents/outline";

import { headingElements, scrollToHeading } from "./block-scroll";

/**
 * 文档大纲（D1）：从 markdown 标题派生的平铺导航。
 *
 * 三件事各自独立，互不耦合：
 *   1. 列表本身是纯数据（`buildOutline` 在 DocEditor 里算好传进来）；
 *   2. 点击 = `scrollToHeading(index)`，与评论跳转共用同一套滚动/轻闪；
 *   3. 当前章节用 IntersectionObserver 跟随滚动，**只改高亮不抢焦点**。
 *
 * 为什么观察器要自己重建：BlockNote 是惰性 chunk，右栏可能先挂载、
 * 标题 DOM 后到；正文编辑也会替换 heading 节点。这里用 MutationObserver
 * 监听新增/删除，标题数量变化时重绑（不按每次击键重绑）。
 */
export function DocOutline({
  items,
  signature,
}: {
  items: OutlineItem[];
  /** 标题结构指纹：标题增删改时变化，驱动观察器重建。 */
  signature: string;
}) {
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (items.length === 0) {
      setActive(0);
      return;
    }
    if (typeof IntersectionObserver === "undefined") return; // 旧环境：不联动，可点击

    let observer: IntersectionObserver | null = null;
    let boundCount = -1;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const bind = () => {
      const els = headingElements();
      if (els.length === boundCount) return;
      boundCount = els.length;
      observer?.disconnect();
      if (els.length === 0) return;

      observer = new IntersectionObserver(
        (entries) => {
          const visible = entries
            .filter((entry) => entry.isIntersecting)
            .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
          const target = visible[0]?.target as HTMLElement | undefined;
          if (!target) return;
          const index = els.indexOf(target);
          if (index >= 0) setActive(index);
        },
        // 顶部留出 sticky 工具条的高度，底部收窄到上三分之一：
        // "当前章节"应该是刚滚过顶部的那个，而不是屏幕中间碰巧出现的那个。
        { rootMargin: "-80px 0px -62% 0px", threshold: [0, 1] },
      );
      for (const el of els) observer.observe(el);
    };

    bind();

    const root = document.querySelector(".blocknote-doc") ?? document.body;
    const mutation = new MutationObserver(() => {
      if (timer) clearTimeout(timer);
      // 编辑时 DOM 变动密集，防抖到 300ms 再比标题数量。
      timer = setTimeout(bind, 300);
    });
    mutation.observe(root, { childList: true, subtree: true });

    return () => {
      if (timer) clearTimeout(timer);
      mutation.disconnect();
      observer?.disconnect();
    };
  }, [items.length, signature]);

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
                  onClick={() => scrollToHeading(item.index)}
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
