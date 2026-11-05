"use client";

import { useMemo, type ReactNode } from "react";

import { BlockContextProvider, type BlockContextValue } from "@/components/render/block-context";
import {
  CanvasBlock,
  ChartBlock,
  FormBlock,
  MarkdownBlock,
  TableBlock,
} from "@/components/render";
import { parseBlocks, type ParsedBlock } from "@/lib/chat/blocks-parser";
import { useReveal } from "@/lib/hooks/use-in-view";

/**
 * 块墙的"活卡"：卡片内直接渲染注册表里的真渲染器。
 *
 * 样例数据来自 `landing.ts` 的 `sample`（围栏 JSON，形状与模型产出完全一致），
 * 走真实的 `parseBlocks` 解析——解析失败降级回图标卡，所以这里永远不可能
 * 因为数据写错而白屏。渲染器是同一份代码：图表会随主题换肤，表格能排序，
 * 表单在 canAsk=false 时按设计禁用提交——landing 上"能看能玩，碰不到数据"。
 *
 * 本组件是客户端组件，而 icon 是 Lucide 组件（函数）：**函数不能跨
 * server→client 边界序列化**，所以图标由 page.tsx（服务端）渲染成
 * ReactNode 传进来，item 的其余字段是纯数据，可以直接传。
 */
export function LiveBlockCard({
  kind,
  label,
  desc,
  sample,
  index,
  icon,
}: {
  kind: string;
  label: string;
  desc: string;
  sample?: string;
  index: number;
  /** 服务端渲染好的图标节点（<Icon />），不能传组件本身。 */
  icon: ReactNode;
}) {
  const { ref, shown } = useReveal<HTMLDivElement>();

  const block = useMemo<ParsedBlock | null>(() => {
    if (!sample) return null;
    try {
      const parsed = parseBlocks(sample);
      return parsed.find((b) => b.kind === kind) ?? null;
    } catch {
      return null;
    }
  }, [sample, kind]);

  return (
    <div
      ref={ref}
      style={{ transitionDelay: `${(index % 2) * 140}ms` }}
      className={`group rounded-2xl border border-foreground/10 bg-card/90 shadow-panel backdrop-blur-sm transition-all duration-700 ease-out hover:border-brand/40 hover:shadow-panel-lg ${
        shown ? "translate-y-0 opacity-100" : "translate-y-8 opacity-0"
      }`}
    >
      <div className="flex h-full flex-col gap-4 p-6 lg:flex-row lg:items-center">
        {/* 左：文字说明 */}
        <div className="lg:w-[38%] lg:shrink-0">
          <div className="inline-flex size-9 items-center justify-center rounded-lg border border-foreground/12 text-brand transition group-hover:border-brand/40">
            {icon}
          </div>
          <h3 className="mt-3 text-sm font-medium text-foreground">{label}</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{desc}</p>
          <code className="mt-3 inline-block rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {kind}
          </code>
        </div>
        {/* 右：真块 */}
        {block && (
          <div className="min-w-0 flex-1 overflow-hidden rounded-xl border border-foreground/[0.07] bg-background/60 p-2">
            <BlockContextProvider value={LIVE_CTX}>
              <SampleBlock block={block} />
            </BlockContextProvider>
          </div>
        )}
      </div>
    </div>
  );
}

/** 块墙里的内容全部是定稿样例：streaming 恒 false（没有"还在长"这回事）。 */
const LIVE_CTX: BlockContextValue = {
  ask: () => {},
  canAsk: false,
  patch: () => {},
  canPatch: false,
  streaming: false,
};

function SampleBlock({ block }: { block: ParsedBlock }) {
  switch (block.kind) {
    case "markdown":
      return <MarkdownBlock source={block.source} />;
    case "chart":
      return <ChartBlock block={block} />;
    case "canvas":
      return <CanvasBlock block={block} />;
    case "table":
      return <TableBlock block={block} />;
    case "form":
      return <FormBlock block={block} />;
    default:
      return null;
  }
}
