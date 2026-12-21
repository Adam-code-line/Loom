"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
 * 路由切换的轻量转场（方案 §8.3）。
 *
 * 以 pathname 为 key 重新挂载内容，触发一次 160ms 的透明度淡入；
 * 只动 opacity，不动 transform——后者会为 sticky 顶栏与阅读左栏
 * 制造新的包含块，反而破坏吸顶。`prefers-reduced-motion` 下由
 * globals.css 直接关掉动画。
 *
 * 高度分两种：
 * - 普通页面用“至少一屏、随内容增长”（min-h-full + shrink-0）。内容列
 *   是独立滚动容器，且本身是 flex 列：只写 min-h-full 不够，flex item
 *   默认 flex-shrink:1，仍会被压回一屏，里面的 sticky 顶栏滚过一屏后
 *   就被包含块截断、不再跟随。必须同时禁止收缩，这一层才会随内容变高。
 * - 对话页与图谱是“铺满视口、内部自己滚”的沉浸式镜头，仍需 flex-1
 *   锁一屏，否则 h-full / flex-1 的布局会塌。
 */

/**
 * 路由转场的 remount key：同一张"页面"在 pathname 变化时不该重挂。
 *
 * 对话页的 `/c/new` 与 `/c/<id>` 共用同一个 ChatPanel：新对话首轮落库后，
 * `useConversationSync` 用 `history.replaceState` 把地址栏从 `/c/new` 换成
 * `/c/<id>`。Next 15 给 replaceState 打了补丁（同步派发 ACTION_RESTORE），
 * `usePathname()` 会立刻变成 `/c/<id>` —— 若直接拿 pathname 当 key，这里会把
 * 刚输出完的对话整棵重挂，`useChatStream` 的消息状态回到空数组，表现为
 * "回答完突然闪回空对话界面"。所以 `/c/*` 归为同一个 key：
 * 进入对话区仍会播一次淡入，会话切换由 ChatStream 自身的 `key={conversationId}`
 * （以及动态段参数导致的页面重建）负责。
 */
export function pageTransitionKey(pathname: string): string {
  if (pathname === "/c/new" || pathname.startsWith("/c/")) return "/c";
  return pathname;
}

export function PageTransition({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const fillViewport = pathname.startsWith("/c/") || pathname === "/docs/graph";
  return (
    <div
      key={pageTransitionKey(pathname)}
      className={`page-enter flex flex-col ${
        fillViewport ? "min-h-0 flex-1" : "min-h-full shrink-0"
      }`}
    >
      {children}
    </div>
  );
}
