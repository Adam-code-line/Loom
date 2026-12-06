"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import {
  blockSignature,
  bnContentTypeToKind,
  tagToBlockKind,
} from "@/lib/documents/comment-anchor";
import { domRangeOffsets } from "@/lib/documents/text-range";

/**
 * 选区评论的 DOM 采集层（C1）。
 *
 * 两套渲染面共用：只读面 `[data-doc-block]`，编辑面 BlockNote 的
 * `.bn-block-outer[data-id]`。约束刻意保守——**只接受落在同一个顶层块内的
 * 非空选区**：跨块的选区没有唯一锚点，退回块级评论（或让用户缩小选区）。
 *
 * 采集时机是 pointerup / 键盘选区，而不是 `selectionchange`：后者在拖拽
 * 过程中每帧都触发，浮钮会跟着手指乱跳。
 */
export interface DomSelectionTarget {
  blockEl: HTMLElement;
  /** data-doc-block / bn-block-outer 的 id。 */
  blockId: string;
  surface: "editor" | "readonly";
  /** 语义块类型：code / paragraph / heading / list / image / markdown / 富围栏 kind。 */
  blockKind: string;
  /** 语义块内容指纹（归一化文本 hash）：blockSig 粗对位用。 */
  blockSig: string;
  /** 选中的文本（trim 过，仅用于兜底 quote）。 */
  text: string;
  /** 块内正文纯文本（与 start/end 同一坐标系）。 */
  blockText: string;
  /** 选区在块文本里的起止下标（左闭右开）。 */
  start: number;
  end: number;
  /** 选区末端的视口矩形（浮钮定位）。 */
  rect: { top: number; left: number; width: number; height: number };
}

/** 只读面（react-markdown 输出）里可当作"一块"的语义标签，按优先级排列。 */
const READONLY_BLOCK_SELECTORS = [
  "pre",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "table",
  "p",
];

/** 在只读块里找最近的语义块（代码/引用/标题/列表/表格/段落）。 */
function findReadonlySemantic(
  common: HTMLElement,
  scope: HTMLElement,
): { el: HTMLElement; kind: string } | null {
  for (const selector of READONLY_BLOCK_SELECTORS) {
    const el = common.closest<HTMLElement>(selector);
    if (el && scope.contains(el)) return { el, kind: tagToBlockKind(selector) };
  }
  return null;
}

export function useDomSelectionComment({
  rootRef,
  enabled,
}: {
  rootRef: RefObject<HTMLElement | null>;
  enabled: boolean;
}) {
  const [target, setTarget] = useState<DomSelectionTarget | null>(null);
  const clear = useCallback(() => setTarget(null), []);

  useEffect(() => {
    if (!enabled) {
      setTarget(null);
      return;
    }

    let raf = 0;
    let settle = 0;

    const capture = () => {
      const root = rootRef.current;
      const selection = window.getSelection();
      if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) {
        setTarget(null);
        return;
      }
      const range = selection.getRangeAt(0);
      const text = selection.toString().trim();
      if (!text) {
        setTarget(null);
        return;
      }

      const common =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as HTMLElement)
          : range.commonAncestorContainer.parentElement;
      if (!common || !root.contains(common)) {
        setTarget(null);
        return;
      }

      // 编辑面优先：取 root 内**最外层**的 bn-block-outer（列表项会嵌套，
      // 评论挂顶层块）。只读面再按语义标签（pre/h/li/p…）取真正的一块。
      const bnBlock = common.closest<HTMLElement>(".bn-block-outer[data-id]");
      const readonlyBlock = common.closest<HTMLElement>("[data-doc-block]");
      let blockEl: HTMLElement | null = null;
      let surface: DomSelectionTarget["surface"] = "readonly";
      let blockKind = "markdown";

      if (bnBlock && root.contains(bnBlock)) {
        let outer = bnBlock;
        for (;;) {
          const parent = outer.parentElement?.closest<HTMLElement>(".bn-block-outer[data-id]");
          if (!parent || !root.contains(parent)) break;
          outer = parent;
        }
        // 跨块选区没有唯一锚点：仍然拒绝（让用户缩小选区）。
        if (!outer.contains(range.startContainer) || !outer.contains(range.endContainer)) {
          setTarget(null);
          return;
        }
        const contentEl = outer.querySelector<HTMLElement>("[data-content-type]");
        blockKind = bnContentTypeToKind(contentEl?.getAttribute("data-content-type") ?? "");
        blockEl = outer;
        surface = "editor";
        // 代码块收窄到 <pre>：指纹与偏移只算代码文本，不含语言 pill 等 chrome。
        if (blockKind === "code") {
          const pre =
            common.closest<HTMLElement>("pre") ??
            contentEl?.querySelector<HTMLElement>("pre") ??
            null;
          if (
            pre &&
            outer.contains(pre) &&
            pre.contains(range.startContainer) &&
            pre.contains(range.endContainer)
          ) {
            blockEl = pre;
          }
        }
      } else if (readonlyBlock && root.contains(readonlyBlock)) {
        const semantic = findReadonlySemantic(common, readonlyBlock);
        if (
          semantic &&
          semantic.el.contains(range.startContainer) &&
          semantic.el.contains(range.endContainer)
        ) {
          blockEl = semantic.el;
          blockKind = semantic.kind;
        } else {
          // 跨段/跨块选区：退回整个只读块（粗粒度，但仍是可评的块）。
          blockEl = readonlyBlock;
          blockKind = "markdown";
        }
        surface = "readonly";
      }
      if (!blockEl) {
        setTarget(null);
        return;
      }

      const offsets = domRangeOffsets(blockEl, range);
      if (!offsets) {
        setTarget(null);
        return;
      }

      const rects = range.getClientRects();
      const rect = rects.length > 0 ? rects[rects.length - 1]! : range.getBoundingClientRect();
      const blockId =
        blockEl.getAttribute("data-id") ??
        blockEl.closest<HTMLElement>("[data-id]")?.getAttribute("data-id") ??
        blockEl.getAttribute("data-doc-block") ??
        blockEl.closest<HTMLElement>("[data-doc-block]")?.getAttribute("data-doc-block") ??
        "";
      const blockText = blockEl.textContent ?? "";

      setTarget({
        blockEl,
        blockId,
        surface,
        blockKind,
        blockSig: blockSignature(blockText),
        text,
        blockText,
        start: offsets.start,
        end: offsets.end,
        rect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
      });
    };

    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(capture);
    };

    const onSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) {
        setTarget(null);
        return;
      }
      // 兜底：双击 / 程序化选中 / 键盘选择不一定有 pointerup，等选区稳定
      // 250ms 后再采集一次。拖拽过程中会不断重置，不会让浮钮跟着手指跑。
      window.clearTimeout(settle);
      settle = window.setTimeout(capture, 250);
    };
    const onPointerUp = () => schedule();
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey || event.key.startsWith("Arrow")) schedule();
    };

    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("keyup", onKeyUp);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(settle);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("keyup", onKeyUp);
    };
  }, [enabled, rootRef]);

  return { target, clear };
}
