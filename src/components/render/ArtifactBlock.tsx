"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Layers } from "lucide-react";

import { getBlock } from "@/lib/extensions/registry";
import { defaultTheme } from "@/themes/default";
import { createAndSave } from "@/lib/artifacts/store";
import { draftFromArtifactBlock } from "@/lib/artifacts/promote";
import { normalizeBlocks } from "@/lib/artifacts/normalize";
import type { ArtifactBlockT } from "@/lib/chat/blocks-schema";

/**
 * 工件块渲染器：与 ComponentBlock 同源，但语义代表"完整落地页片段"。
 *
 * 与其它块的差别在于标题条右侧的「提升为工件」：
 *   - 对话适合"看一眼"，但精修需要三栏工作台（对话 / 预览 / 检视器）。
 *   - 点击后把 payload 折算成一个 Artifact 存起来（lib/artifacts/promote.ts），
 *     再跳到 /workspace/<id>，之后的编辑从这里开始累积。
 *
 * 有两种形态，必须都支持（早期版本只处理了第一种，导致最常见的那种反而是坏的）：
 *   A. blockKind 是已注册区块（如 hero）——payload 就是该区块的 props，直接渲染。
 *   B. blockKind 是一个"页面"占位（如 page）——payload.blocks 才是内容，
 *      这种没有对应的 BlockSpec，因此不能走 render，改为列出区块清单 + 提升入口。
 */
export function ArtifactBlock({ block }: { block: ArtifactBlockT }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const spec = getBlock(block.blockKind);
  const draft = draftFromArtifactBlock(block);
  const pageBlocks = spec ? [] : normalizeBlocks((block.payload ?? {}).blocks);

  async function promote() {
    if (!draft) {
      console.error(`[loom] 无法从工件块提升：blockKind=${block.blockKind}`);
      return;
    }
    setBusy(true);
    // 等落库完成再跳转：工作台的服务端渲染会直接按 id 查库，
    // 抢跑会让用户看到一个"没有找到这个工件"。
    const artifact = await createAndSave(draft);
    router.push(`/workspace/${artifact.id}`);
  }

  const title = spec
    ? `工件 · ${spec.label}`
    : pageBlocks.length > 0
      ? `页面提案 · ${pageBlocks.length} 个区块`
      : `工件 · ${block.blockKind}`;

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-foreground/10 bg-card shadow-panel">
      {/* 标题条：沿用工作台的"卡片标题走灰"层次，并承载提升入口 */}
      <div className="panel-header-surface flex items-center justify-between gap-2 border-b border-foreground/[0.07] px-4 py-2">
        <span className="flex min-w-0 items-center gap-2 text-xs uppercase tracking-wider text-muted-foreground">
          <span className="inline-block size-1.5 shrink-0 rounded-full bg-foreground/40" />
          <span className="truncate">{title}</span>
        </span>

        <button
          type="button"
          onClick={() => void promote()}
          disabled={!draft || busy}
          title={
            draft
              ? "把这段内容提升为可逐块精修的工件"
              : "这段内容里没有可识别的区块，无法提升"
          }
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <ArrowUpRight className="size-3" />
          {busy ? "正在打开…" : "提升为工件"}
        </button>
      </div>

      <div className="p-4">
        {spec ? (
          spec.render({ payload: block.payload, theme: defaultTheme })
        ) : pageBlocks.length > 0 ? (
          <div className="space-y-2">
            {pageBlocks.map((node) => (
              <div
                key={node.id}
                className="flex items-center gap-2 rounded-lg border border-foreground/10 bg-muted/50 px-3 py-2"
              >
                <Layers className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="text-xs text-foreground">
                  {getBlock(node.kind)?.label ?? node.kind}
                </span>
              </div>
            ))}
            <p className="pt-1 text-[11px] leading-relaxed text-muted-foreground">
              页面提案在对话里只做概览。点右上角「提升为工件」，即可在预览里看到真实效果、
              并用检视器逐块改文案与配色。
            </p>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-foreground/15 p-4 text-sm text-muted-foreground">
            未注册的工件：
            <code className="ml-1 rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-foreground">
              {block.blockKind}
            </code>
            <div className="mt-1 text-xs">
              在 <code className="font-mono">src/extensions/blocks/</code> 下新增同名
              BlockSpec 即可启用。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
