import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";

/**
 * 文档页骨架（剪藏可感知 / 通用跳转）。
 *
 * 文档页是 `force-dynamic` 的 RSC，导航期间没有 loading 边界时旧页面会
 * 原地冻结，用户看到的只是"点了没反应"。这层骨架与正文同版式（标题、
 * 元信息、段落），让 push 后立刻有落点；剪藏动线里它正好接住弹窗成功态
 * 之后的那一拍：弹窗骨架 → 页骨架 → 正文。
 *
 * 只铺装饰性灰条（shimmer 同 BlockPending），读屏只念一行状态。
 */
const LINES = ["w-full", "w-[92%]", "w-full", "w-[86%]", "w-[64%]"] as const;

export default function DocLoading() {
  return (
    <AppShell>
      <AppHeader back={{ href: "/docs/wiki", title: "回到知识库" }} title="文档" />
      <main className="mx-auto max-w-3xl px-4 py-10" aria-busy="true">
        <span role="status" className="sr-only">
          正在打开文档…
        </span>
        <div aria-hidden>
          {/* 标题 + 元信息行 */}
          <div className="shimmer h-7 w-2/3 animate-shimmer rounded-lg" />
          <div className="mt-4 flex items-center gap-2">
            <div className="shimmer h-3 w-28 animate-shimmer rounded" />
            <div className="shimmer h-3 w-14 animate-shimmer rounded" />
            <div className="shimmer h-3 w-16 animate-shimmer rounded" />
          </div>
          {/* 正文段落 */}
          <div className="mt-8 space-y-2.5">
            {LINES.map((width, index) => (
              <div
                key={index}
                className={`shimmer h-3 animate-shimmer rounded ${width}`}
              />
            ))}
          </div>
          <div className="mt-6 space-y-2.5">
            {LINES.map((width, index) => (
              <div
                key={index}
                className={`shimmer h-3 animate-shimmer rounded ${width}`}
              />
            ))}
          </div>
        </div>
      </main>
    </AppShell>
  );
}
