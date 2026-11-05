"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 进入视口一次性点亮（首页卡片"生长"动画用）。
 *
 * 降级链是刻意的：
 *   1. `prefers-reduced-motion: reduce`——用户要求减少动效，直接显示；
 *   2. 视口窄于 lg（移动端 / 竖屏平板）——滚动动画在小屏上最容易出现
 *      掉帧与布局抖动，直接显示。动画只留给桌面端。
 *
 * "一次性"（点亮后不再熄灭）：landing 是单向浏览的页面，滚回来再播一遍
 * 是打扰不是惊喜，也让 IO 可以尽早 disconnect。
 */
export function useReveal<T extends HTMLElement>(rootMargin = "0px 0px -8% 0px") {
  const ref = useRef<T | null>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(true);
      return;
    }
    if (!window.matchMedia("(min-width: 1024px)").matches) {
      setShown(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShown(true);
          io.disconnect();
        }
      },
      { rootMargin },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [rootMargin]);

  return { ref, shown };
}
