"use client";

import { useEffect, useState } from "react";

/**
 * 断点匹配 hook。SSR / 首帧返回 `serverFallback`（默认 false），挂载后同步
 * 真实值——不用 `useSyncExternalStore` 的 server snapshot 也能避免 hydration
 * 不一致，代价是首帧按"窄屏"渲染，第二帧才切到桌面分支。
 *
 * 用途：**按断点只挂载一套**评论容器（xl 右栏 / 窄屏抽屉）。此前两套同时
 * 挂载、只靠 CSS 藏抽屉，导致 xl 下"遮罩在、内容不在"的空浮层。
 */
export function useMediaQuery(query: string, serverFallback = false): boolean {
  const [matches, setMatches] = useState(serverFallback);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    const sync = () => setMatches(mql.matches);
    sync();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", sync);
      return () => mql.removeEventListener("change", sync);
    }
    // Safari < 14：只有已废弃的 addListener。
    mql.addListener(sync);
    return () => mql.removeListener(sync);
  }, [query]);

  return matches;
}
