"use client";

import { Fragment, useState } from "react";
import { BookOpen } from "lucide-react";

import type { SourceBlockT } from "@/lib/chat/blocks-schema";
import { SourceBlock } from "@/components/render/SourceBlock";

/**
 * 注入命中横幅（智库可感知方案 阶段三 F）："AI 读过你的资料"。
 *
 * 数据源 = 消息里模型输出的 source 块（服务端 PACK_HEADER 教模型在引用
 * 注入文档时输出；对话主动检索接入后，工具检索到的文档同样走 source 块）——
 * **真实检索/注入驱动**：库为空 → 没有资料 → 模型不写 source 块 → 横幅不渲染。
 * 横幅出现本身就是"库在工作"的证据，零造假。
 *
 * 形式：气泡顶部一行横幅（N 篇 + 标题预览），点击展开为原 SourceBlock
 * 列表（复用既有渲染）；展开后主列表里不再重复渲染 source 块。
 * 历史消息同样生效（source 块持久在消息正文里，刷新后仍解析得出）。
 */

/** 从解析块中收集 source 块（纯函数，verify 直测）。 */
export function collectSourceBlocks(
  blocks: Array<{ kind: string }>,
): SourceBlockT[] {
  return blocks.filter((b): b is SourceBlockT => b.kind === "source");
}

export function WikiInjectBanner({ sources }: { sources: SourceBlockT[] }) {
  const [open, setOpen] = useState(false);
  if (sources.length === 0) return null;

  const preview = sources
    .slice(0, 2)
    .map((s) => `《${s.title}》`)
    .join("、");
  const more = sources.length > 2 ? ` 等 ${sources.length} 篇` : "";

  return (
    <div className="mb-2 rounded-lg border border-brand/25 bg-brand/[0.06] px-3 py-2 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left text-muted-foreground transition-colors hover:text-foreground"
      >
        <BookOpen className="size-3.5 shrink-0 text-brand" aria-hidden />
        <span className="min-w-0 flex-1">
          本次回答参考了你库里的{" "}
          <b className="font-semibold text-foreground">{sources.length}</b> 篇资料
          —— {preview}
          {more}
        </span>
        <span className="shrink-0 tabular-nums" aria-hidden>
          {open ? "▴" : "▾"}
        </span>
      </button>
      {open ? (
        <div className="mt-1.5 border-t border-brand/20 pt-1">
          {sources.map((s, i) => (
            <Fragment key={`${s.docId}-${i}`}>
              <SourceBlock block={s} />
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  );
}
