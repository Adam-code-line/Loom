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
 * 查询参数变化（分页、筛选）不重挂载，避免列表翻页也被当成换页。
 */
export function PageTransition({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <div key={pathname} className="page-enter flex min-h-0 flex-1 flex-col">
      {children}
    </div>
  );
}
