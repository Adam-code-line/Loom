import { Loader2 } from "lucide-react";

/**
 * 富块"生成中"占位。
 *
 * 流式输出时围栏还没写完（不是合法 JSON），此时渲染原始代码既难看又会把
 * 用户的注意力从"正在做的事"拉到"半截 JSON"上。这里给一个骨架屏顶上，
 * 等围栏闭合、解析成功后再由 BlockScheduler 换成真正的富组件。
 *
 * 骨架就是几条灰色横条 + shimmer 扫光：不假装知道最终图形长什么样，
 * 只表达"这里会有一个东西"。
 */
const KIND_LABEL: Record<string, string> = {
  chart: "图表",
  canvas: "画布",
  component: "组件",
  artifact: "工件",
};

export function BlockPending({
  kind,
  received = 0,
}: {
  /** 围栏标注的块类型；未知时统称"区块"。 */
  kind?: string | null;
  /** 已收到的正文字符数。 */
  received?: number;
}) {
  const label = (kind && KIND_LABEL[kind]) || "区块";

  return (
    <div className="my-3 rounded-xl border border-foreground/10 bg-card p-4 shadow-panel">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 shrink-0 animate-spin" />
        <span>正在生成{label}…</span>
        {received > 0 ? (
          <span className="font-mono text-[10px] text-muted-foreground/70">
            {received.toLocaleString()} 字
          </span>
        ) : null}
      </div>

      {/* aria-hidden：骨架是纯装饰，读屏只需要上面那行文字。 */}
      <div className="mt-3 space-y-2" aria-hidden>
        <div className="shimmer h-3 w-1/3 animate-shimmer rounded" />
        <div className="shimmer h-24 w-full animate-shimmer rounded-lg" />
        <div className="shimmer h-3 w-1/2 animate-shimmer rounded" />
      </div>
    </div>
  );
}
