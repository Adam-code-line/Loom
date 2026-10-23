"use client";

import { useMemo } from "react";
import { Plus, Search } from "lucide-react";
import { useState } from "react";

import { LAYOUT_BLOCK_ORDER } from "@/components/blocks";
import type { ArtifactBlockNode } from "@/lib/artifacts/types";
import { listBlocks } from "@/lib/extensions/registry";
import type { BlockSpec } from "@/lib/extensions/types";
import { cn, nid } from "@/lib/utils";

/**
 * 区块库：列出所有 category = "layout" 的可插入区块。
 *
 * 列表完全来自中央 Registry，所以用户在自己项目里注册的落地页区块会自动出现在这里，
 * 不需要改这个文件。排序按落地页的自然阅读顺序（LAYOUT_BLOCK_ORDER），
 * 不在顺序表里的（例如用户扩展）排在末尾。
 *
 * 插入时用 spec.example 作为初始 payload；没有 example 则从 schema 解析默认值，
 * 再不行就给空对象——保证插进来的区块不会因为缺字段直接崩溃。
 */

/**
 * 这几类是纯"渲染壳"，本身不是可插入的内容区块，需要排除。
 *
 * chart / canvas 曾经也在这里——它们既是对话的渲染壳，也是可插入页面的积木
 * （对话里生成的图表要能原样变成工件的区块），所以已经移出，
 * 并随 category: "layout" 一起进入本列表。
 */
const RESERVED = new Set(["markdown", "component", "artifact"]);

function pickInitialProps(spec: BlockSpec<unknown>): Record<string, unknown> {
  if (spec.example && typeof spec.example === "object") {
    return spec.example as Record<string, unknown>;
  }
  const parsed = spec.schema.safeParse({});
  if (parsed.success && parsed.data && typeof parsed.data === "object") {
    return parsed.data as Record<string, unknown>;
  }
  return {};
}

export function BlockLibrary({
  onAdd,
}: {
  onAdd: (node: ArtifactBlockNode) => void;
}) {
  const [query, setQuery] = useState("");

  const blocks = useMemo(() => {
    const layout = listBlocks().filter(
      (b) => b.category === "layout" && !RESERVED.has(b.kind),
    );
    const rank = (kind: string) => {
      const i = LAYOUT_BLOCK_ORDER.indexOf(kind);
      return i < 0 ? LAYOUT_BLOCK_ORDER.length : i;
    };
    return layout.sort((a, b) => rank(a.kind) - rank(b.kind));
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return blocks;
    return blocks.filter(
      (b) =>
        b.label.toLowerCase().includes(q) ||
        b.kind.toLowerCase().includes(q) ||
        (b.description ?? "").toLowerCase().includes(q),
    );
  }, [blocks, query]);

  return (
    <div className="flex h-full flex-col">
      <div className="panel-header-surface shrink-0 border-b border-foreground/[0.07] px-3 py-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索区块"
            className="w-full rounded-lg border border-foreground/12 bg-card py-1.5 pl-8 pr-2.5 text-xs text-foreground shadow-panel outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {filtered.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            没有匹配的区块
          </p>
        ) : (
          filtered.map((spec) => (
            <button
              key={spec.kind}
              type="button"
              onClick={() =>
                onAdd({
                  id: nid("blk"),
                  kind: spec.kind,
                  props: pickInitialProps(spec as BlockSpec<unknown>),
                })
              }
              className={cn(
                "group flex w-full items-start gap-3 rounded-xl border border-foreground/10 bg-card p-3 text-left shadow-panel transition",
                "hover:border-foreground/25 hover:shadow-panel-lg",
              )}
            >
              <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-foreground/10 bg-muted text-muted-foreground transition group-hover:border-foreground/25 group-hover:text-foreground">
                <Plus className="size-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate text-xs font-medium text-foreground">
                    {spec.label}
                  </span>
                  <code className="shrink-0 rounded bg-foreground/[0.06] px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                    {spec.kind}
                  </code>
                </span>
                {spec.description ? (
                  <span className="mt-1 block line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                    {spec.description}
                  </span>
                ) : null}
              </span>
            </button>
          ))
        )}
      </div>

      <div className="shrink-0 border-t border-foreground/[0.07] px-3 py-2 text-[11px] text-muted-foreground">
        共 {blocks.length} 个可插入区块 · 来自运行时注册表
      </div>
    </div>
  );
}
