"use client";

import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";

/**
 * 历史回退式返回键（AppHeader 的 back="history" 档）。
 *
 * 为什么不用 <Link href>：设置页这类"没有唯一父级"的页面可能从**任何**
 * 页面（对话 / 文档 / 任务台）经由用户菜单进入，写死 href 必然有来路错配
 * （从对话页进来却退到文档列表）。用 router.back() 退到真实来路。
 *
 * 边角：直接从外链打开设置页时，历史栈里没有应用内记录，back() 会退出
 * 站点——用 `window.history.state` 是否存在判断（Next 接管的导航会在
 * history.state 里写入路由树，外链落地首条没有），没有就回落到兜底路由。
 *
 * 样式与 AppHeader 固定档返回键保持一致（同一个视觉槽位）。
 */
export function BackButton({
  fallbackHref,
  title,
}: {
  fallbackHref: string;
  title: string;
}) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => {
        if (window.history.state) router.back();
        else router.push(fallbackHref);
      }}
      className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-foreground/12 bg-card text-muted-foreground transition hover:text-foreground"
      title={title}
    >
      <ArrowLeft className="size-3.5" />
    </button>
  );
}
