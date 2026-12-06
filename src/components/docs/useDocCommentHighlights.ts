"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  isLegacyAnchor,
  locateQuoteRange,
  normalizeAnchorText,
  resolveAnchor,
} from "@/lib/documents/comment-anchor";
import { buildTextIndex, rangeFromOffsets } from "@/lib/documents/text-range";

import { blockElements, scrollToBlock, scrollToElement } from "./block-scroll";
import type { CommentItem } from "./DocComments";

/**
 * 评论引文高亮（C1）：把未解决评论的 quote 在正文里标出来。
 *
 * 用 **CSS Custom Highlight API** 而不是插入 `<mark>`：正文是 React /
 * ProseMirror 管理的 DOM，手动包节点会被下一次渲染抹掉（甚至拆坏编辑器）。
 * Highlight 只登记 Range，不改变 DOM 结构，天然与两套渲染面共存。
 *
 * 浏览器不支持时静默降级：不画高亮，但"点评论 → 滚到块"仍然可用——
 * 高亮是增强，不是定位的前提。
 */

const COMMENT_HIGHLIGHT = "doc-comment";
const FOCUS_HIGHLIGHT = "doc-comment-focus";
const STYLE_ID = "loom-doc-comment-highlight-style";

/**
 * 高亮样式运行时注入。
 *
 * 不放进 globals.css 的原因很实际：Turbopack 的 CSS 解析器（LightningCSS）
 * 还不认 `::highlight()` 这个伪元素，构建期遇到会直接报 "not a valid
 * pseudo-element" 并失败。浏览器支持度已经够（Chrome 105+ / Safari 17.2+），
 * 运行时注入 <style> 既绕开构建器限制，也和"不支持就静默降级"的策略一致。
 */
function ensureHighlightStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
::highlight(${COMMENT_HIGHLIGHT}) {
  background-color: hsl(var(--brand) / 0.16);
  text-decoration: underline dotted hsl(var(--brand) / 0.55);
  text-underline-offset: 2px;
}
::highlight(${FOCUS_HIGHLIGHT}) {
  background-color: hsl(var(--brand) / 0.34);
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

function supportsHighlight(): boolean {
  return typeof Highlight !== "undefined" && registry() !== null;
}

function paint(name: string, ranges: Range[]): void {
  const reg = registry();
  if (!reg || typeof Highlight === "undefined") return;
  if (ranges.length === 0) {
    reg.delete(name);
    return;
  }
  reg.set(name, new Highlight(...ranges));
}

export function useDocCommentHighlights({
  items,
  spanHashes,
  spanRaws,
  layoutKey,
}: {
  items: CommentItem[];
  spanHashes: string[];
  spanRaws: string[];
  /** 布局版本（右栏开合等）：变化时重测 Range。 */
  layoutKey?: string;
}) {
  const rangesRef = useRef(new Map<string, Range>());
  const seqsRef = useRef(new Map<string, number>());
  const elementsRef = useRef(new Map<string, HTMLElement>());
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const ranges = new Map<string, Range>();
    const seqs = new Map<string, number>();
    const elements = new Map<string, HTMLElement>();
    const list: Range[] = [];

    const blocks = blockElements();
    // 同一元素在一条评论里可能被反复测量（引文 + 退化找块），缓存文本索引。
    const indexCache = new WeakMap<HTMLElement, ReturnType<typeof buildTextIndex>>();
    const textIndexOf = (el: HTMLElement) => {
      const hit = indexCache.get(el);
      if (hit) return hit;
      const index = buildTextIndex(el);
      indexCache.set(el, index);
      return index;
    };

    for (const item of items) {
      if (item.resolved || !item.anchor) continue;
      const anchor = item.anchor;

      // 旧锚点（有 span 下标）：沿用 seq 对位，行为不变。
      if (isLegacyAnchor(anchor)) {
        const resolved = resolveAnchor(anchor, spanHashes, spanRaws);
        if (resolved.status === "lost") continue;
        seqs.set(item.id, resolved.seq);
        const element = blocks[resolved.seq];
        if (!element) continue;
        elements.set(item.id, element);
        const index = textIndexOf(element);
        const hit = locateQuoteRange(index.text, anchor);
        if (!hit) continue;
        const range = rangeFromOffsets(index, hit.start, hit.end);
        if (!range) continue;
        ranges.set(item.id, range);
        list.push(range);
        continue;
      }

      // 新块级锚点：全正文按引文找（跨编辑/只读两面），命中即滚到并高亮。
      if (anchor.quote) {
        let matched = false;
        for (const element of blocks) {
          const index = textIndexOf(element);
          const hit = locateQuoteRange(index.text, anchor);
          if (!hit) continue;
          const range = rangeFromOffsets(index, hit.start, hit.end);
          if (!range) continue;
          ranges.set(item.id, range);
          list.push(range);
          elements.set(item.id, element);
          matched = true;
          break;
        }
        if (matched) continue;
      }

      // 没有引文（或引文已删）：按 hint / 块指纹退化为"滚到这块"，不猜句子。
      const needle = anchor.hint ? normalizeAnchorText(anchor.hint) : "";
      let placed = false;
      if (needle) {
        for (const element of blocks) {
          if (normalizeAnchorText(textIndexOf(element).text).includes(needle)) {
            elements.set(item.id, element);
            placed = true;
            break;
          }
        }
      }
      // 纯图片块没有文字：按 kind 找同类块兜底，至少能滚到那张图。
      if (!placed && anchor.kind === "image") {
        const imageBlock = blocks.find(
          (element) =>
            element.matches('[data-content-type="image"]') ||
            Boolean(element.querySelector('[data-content-type="image"], img')),
        );
        if (imageBlock) elements.set(item.id, imageBlock);
      }
    }

    rangesRef.current = ranges;
    seqsRef.current = seqs;
    elementsRef.current = elements;
    paint(COMMENT_HIGHLIGHT, list);
  }, [items, spanHashes, spanRaws, layoutKey, tick]);

  // 视口尺寸变化（窗口缩放 / 侧栏开合改变正文宽度）后 Range 的矩形会变，
  // 重新测量一次；不重算也没有错误，只是高亮框可能暂时盖偏。
  useEffect(() => {
    ensureHighlightStyles();
    const onResize = () => setTick((value) => value + 1);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      const reg = registry();
      reg?.delete(COMMENT_HIGHLIGHT);
      reg?.delete(FOCUS_HIGHLIGHT);
    };
  }, []);

  /** 点评论卡片/引文：滚到那句话并短暂加强高亮；没有引文就滚到块。 */
  const locate = useCallback((commentId: string) => {
    const range = rangesRef.current.get(commentId);
    if (range) {
      const rect = range.getBoundingClientRect();
      window.scrollTo({
        top: Math.max(0, rect.top + window.scrollY - window.innerHeight / 2 + rect.height / 2),
        behavior: "smooth",
      });
      if (!supportsHighlight()) return;
      paint(FOCUS_HIGHLIGHT, [range.cloneRange()]);
      window.setTimeout(() => {
        registry()?.delete(FOCUS_HIGHLIGHT);
      }, 1400);
      return;
    }
    const element = elementsRef.current.get(commentId);
    if (element) {
      scrollToElement(element);
      return;
    }
    const seq = seqsRef.current.get(commentId);
    if (seq !== undefined) scrollToBlock(seq);
  }, []);

  return { locate, supportsHighlight: supportsHighlight() };
}
