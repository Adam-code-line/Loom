"use client";

import { useEffect, useState } from "react";

import { locateQuoteRange } from "@/lib/documents/comment-anchor";
import { buildTextIndex, rangeFromOffsets } from "@/lib/documents/text-range";

import { blockElements, scrollToElement } from "./block-scroll";

/**
 * 引用片段落地条（A3）。
 *
 * 从对话里的 source 块点「来自《…》」带 `?chunk=<seq>` 进阅读页时渲染：
 * 先把片段原文摊开给人看（**不依赖定位成功**），再尝试在正文里高亮那一句。
 *
 * 定位策略是"引文匹配"而不是"块下标"：chunk 的 seq 是切分器的事，
 * 与渲染块的 DOM 顺序不是一一对应（一个 chunk 可能合并了多个段落），
 * 而引文匹配在编辑态 / 只读态都成立（与评论高亮同一套工具）。
 * 文档改过、引文找不到时不硬猜：条子如实说"正文已改动"，正文照常可读。
 */

const HIGHLIGHT = "doc-chunk-focus";
const STYLE_ID = "loom-doc-chunk-focus-style";

/** 高亮样式运行时注入（原因同评论高亮：LightningCSS 不认 `::highlight()`）。 */
function ensureStyle(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
::highlight(${HIGHLIGHT}) {
  background-color: hsl(var(--brand) / 0.28);
  text-decoration: underline solid hsl(var(--brand) / 0.6);
  text-underline-offset: 3px;
}
`;
  document.head.appendChild(style);
}

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

function registry(): HighlightRegistryLike | null {
  if (typeof CSS === "undefined") return null;
  return (CSS as unknown as { highlights?: HighlightRegistryLike }).highlights ?? null;
}

type FocusState = "pending" | "located" | "missing";

export function ChunkFocus({ seq, quote }: { seq: number; quote: string }) {
  const [state, setState] = useState<FocusState>("pending");

  useEffect(() => {
    ensureStyle();
    let cancelled = false;
    let timer = 0;
    // 只匹配引文前缀：片段可能很长，整段做 needle 反而更容易因渲染差异失配。
    const needle = { quote: quote.replace(/…$/, "").slice(0, 80) };
    const deadline = Date.now() + 3_000;

    const tryLocate = () => {
      if (cancelled) return;
      const blocks = blockElements();
      if (blocks.length > 0) {
        for (const element of blocks) {
          const index = buildTextIndex(element);
          const hit = locateQuoteRange(index.text, needle);
          if (!hit) continue;
          const range = rangeFromOffsets(index, hit.start, hit.end);
          if (!range) continue;
          registry()?.set(HIGHLIGHT, new Highlight(range));
          scrollToElement(element);
          setState("located");
          return;
        }
        setState("missing");
        return;
      }
      // 只读面首帧就有块；BlockNote 编辑面要等编辑器挂载，轮询到超时为止。
      if (Date.now() < deadline) {
        timer = window.setTimeout(tryLocate, 120);
        return;
      }
      setState("missing");
    };

    tryLocate();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      registry()?.delete(HIGHLIGHT);
    };
  }, [seq, quote]);

  return (
    <div className="mb-4 rounded-lg border border-brand/25 bg-brand/[0.06] px-3 py-2">
      <div className="flex items-center gap-2 text-2xs text-muted-foreground">
        <span className="shrink-0 rounded border border-brand/40 bg-brand/10 px-1 py-px text-3xs text-brand">
          引用片段
        </span>
        <span className="tabular-nums">第 {seq + 1} 段</span>
        <span className="text-muted-foreground/70">
          {state === "located"
            ? "已在正文高亮"
            : state === "missing"
              ? "正文已改动，未定位到原句"
              : "正在定位…"}
        </span>
      </div>
      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-foreground/90">
        “{quote}”
      </p>
    </div>
  );
}
