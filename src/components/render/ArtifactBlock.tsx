"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FilePlus2, Layers, Loader2 } from "lucide-react";

import { getBlock } from "@/lib/extensions/registry";
import { mascotSend } from "@/lib/mascot/store";
import { serializeArtifactToMarkdown } from "@/lib/artifacts/serialize";
import { normalizeBlocks } from "@/lib/artifacts/normalize";
import type { ArtifactBlockNode } from "@/lib/artifacts/types";
import type { ArtifactBlockT } from "@/lib/chat/blocks-schema";

/**
 * 工件块渲染器：与 ComponentBlock 同源，但语义代表"完整落地页片段"。
 *
 * 工件退役（§7.1，期⑤）后标题条右侧是「存为文档」：把 payload 折算成
 * markdown（serializeArtifactToMarkdown）直接建成一篇文档——「提升为工件」
 * 的工作台路径退役，收藏与沉淀统一走文档。
 *
 * 有两种形态，必须都支持（早期版本只处理了第一种，导致最常见的那种反而是坏的）：
 *   A. blockKind 是已注册区块（如 hero）——payload 就是该区块的 props，直接渲染。
 *   B. blockKind 是一个"页面"占位（如 page）——payload.blocks 才是内容，
 *      这种没有对应的 BlockSpec，因此不能走 render，改为列出区块清单 + 保存入口。
 */
export function ArtifactBlock({ block }: { block: ArtifactBlockT }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const spec = getBlock(block.blockKind);
  const pageBlocks = spec ? [] : normalizeBlocks((block.payload ?? {}).blocks);

  // 折算成工件节点序列：形态 A 的 payload 本身就是一个块的 props；
  // 形态 B 是一组页面块。serializeArtifactToMarkdown 两头都吃。
  const nodes: ArtifactBlockNode[] = spec
    ? [{ id: block.id, kind: block.blockKind, props: block.payload }]
    : pageBlocks;

  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const content = serializeArtifactToMarkdown(nodes);
      const res = await fetch("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: spec ? spec.label : "页面提案",
          content,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { document?: { id?: string } };
      if (!data.document?.id) throw new Error("服务端没有返回文档 id");
      mascotSend("DOC_SAVED");
      router.push(`/docs/${data.document.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
      setBusy(false);
    }
  }

  const title = spec
    ? `工件 · ${spec.label}`
    : pageBlocks.length > 0
      ? `页面提案 · ${pageBlocks.length} 个区块`
      : `工件 · ${block.blockKind}`;

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-foreground/10 bg-card shadow-panel">
      {/* 标题条：沿用工作台的"卡片标题走灰"层次，并承载保存入口 */}
      <div className="panel-header-surface flex items-center justify-between gap-2 border-b border-foreground/[0.07] px-4 py-2">
        <span className="flex min-w-0 items-center gap-2 text-xs uppercase tracking-wider text-muted-foreground">
          <span className="inline-block size-1.5 shrink-0 rounded-full bg-foreground/40" />
          <span className="truncate">{title}</span>
        </span>

        <span className="relative inline-flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy || nodes.length === 0}
            title={
              nodes.length > 0
                ? "把这段内容存成一篇文档（原文入库，可搜索可导出）"
                : "这段内容里没有可保存的区块"
            }
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busy ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <FilePlus2 className="size-3" />
            )}
            {busy ? "正在保存…" : "存为文档"}
          </button>
          {error ? (
            <span className="absolute right-0 top-full mt-1 max-w-56 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] text-destructive shadow-panel">
              {error}
            </span>
          ) : null}
        </span>
      </div>

      <div className="p-4">
        {spec ? (
          // 同 ComponentBlock：spec 产物不可控，兜底壳把溢出转横向滚动，
          // 而不是被外层 overflow-hidden 静默裁掉（内容会看得见、滚得到）。
          <div className="w-full min-w-0 overflow-x-auto">
            {spec.render({ payload: block.payload })}
          </div>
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
              页面提案在对话里只做概览。点右上角「存为文档」，即可把全部区块
              原样收进一篇文档（可继续编辑、发布）。
            </p>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-foreground/15 p-4 text-sm text-muted-foreground">
            未注册的工件：
            <code className="ml-1 rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-foreground">
              {block.blockKind}
            </code>
            <div className="mt-1 text-xs">
              在 <code className="font-mono">src/extensions/blocks/</code>{" "}
              下新增同名 BlockSpec 即可启用。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
