"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";

/**
 * 工件预览框：同源 iframe + React Portal。
 *
 * 为什么用 iframe 而不是普通 div？
 *   - 工件是"整页产物"，它内部的全局样式（body 背景、字体、盒模型）不应该污染工作台本身；
 *   - 视口宽度切换（桌面 / 平板 / 手机）需要一个真实独立的文档环境才准确；
 *   - 发布快照与预览共用同一套渲染结果，所见即所得。
 *
 * 为什么用 Portal 而不是 srcdoc？
 *   - srcdoc 需要把 React 树序列化成 HTML 字符串，交互与增量更新都会丢；
 *   - Portal 让工件组件仍然是"活的" React 树，改一个 props 只重渲染对应区块。
 *
 * 样式同步：iframe 内是独立的文档，父文档的 Tailwind 样式不会自动生效。
 * 因此挂载时把父文档的 <style> / <link rel=stylesheet> 全量克隆进 iframe head，
 * 再追加一层预览基线（白底、零边距、隐藏主文档的渐变背景）。
 *
 * 安全：sandbox 只开 allow-same-origin，不开 allow-scripts。
 * iframe 内无法执行任何脚本；父文档只能通过 DOM API 操作它（Portal 正是这么做的）。
 */

export interface PreviewFrameProps {
  children: React.ReactNode;
  /** 逻辑视口宽度（CSS px）。 */
  width: number;
  /** 逻辑视口高度（CSS px）。 */
  height: number;
  /** 缩放比例，1 = 100%。 */
  zoom?: number;
  /** 需要注入 iframe 的额外 CSS（主题 token 等），变化时自动替换。 */
  css?: string;
  /** 区块点击回调。传入后，点击预览里的任意区块会回传它的 data-loom-block。 */
  onBlockSelect?: (blockId: string) => void;
  className?: string;
}

/**
 * 预览基线样式 + 主题变量的默认值。
 *
 * 白名单区块只引用这些语义变量，因此换主题 = 换变量，而不是改组件。
 * 变量默认值代表"中性灰"主题（PREVIEW_THEMES[0]）。
 *
 * 这份默认值刻意同步写进 iframe 的 head（而不是只依赖父文档克隆过来的样式表），
 * 因为生产环境父文档是 <link rel=stylesheet>，克隆到 iframe 后是异步生效的；
 * 把它内联在 iframe 里可以让首帧就有正确的颜色，避免闪一下无样式内容。
 * 与 `src/app/globals.css` 的 `:root` 保持同名同值（那边负责对话内工件渲染）。
 */
const BASE_CSS = `
:root {
  --loom-surface: #ffffff;
  --loom-surface-alt: #f8fafc;
  --loom-heading: #0f172a;
  --loom-body: #475569;
  --loom-muted: #64748b;
  --loom-border: #e2e8f0;
  --loom-strong: #0f172a;
  --loom-strong-fg: #ffffff;
  --loom-strong-body: #cbd5e1;
  --loom-strong-alt: #334155;
  --loom-btn: #0f172a;
  --loom-btn-fg: #ffffff;
  --loom-accent: #6d5bff;
}
html, body {
  margin: 0;
  padding: 0;
  background: var(--loom-surface);
  background-image: none;
  color: var(--loom-heading);
  font-family: Inter, "PingFang SC", "Noto Sans SC", ui-sans-serif, system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}
body { min-height: 100%; overflow-x: hidden; }
* { box-sizing: border-box; }

/* 区块选中 / 悬停提示：只在工作台预览里出现，靠 data 属性驱动 */
[data-loom-block] { position: relative; }
[data-loom-block]:hover { outline: 1px dashed rgba(109, 91, 255, 0.5); outline-offset: -1px; }
[data-loom-block][data-loom-selected="true"] {
  outline: 2px solid var(--loom-accent);
  outline-offset: -2px;
}
`;

/** 把父文档的样式表克隆进目标文档（先清掉上一次克隆的，避免重复累积）。 */
function syncStyles(from: Document, to: Document): void {
  to.head
    .querySelectorAll("[data-loom-preview]")
    .forEach((node) => node.remove());

  const sources = from.querySelectorAll(
    'style, link[rel="stylesheet"], link[rel="preload"][as="style"]',
  );

  for (const node of Array.from(sources)) {
    const clone = node.cloneNode(true) as HTMLElement;
    clone.setAttribute("data-loom-preview", "style");
    to.head.appendChild(clone);
  }

  // 基线样式放在最后，保证同优先级下能覆盖克隆过来的主文档 body 规则。
  const base = to.createElement("style");
  base.setAttribute("data-loom-preview", "base");
  base.textContent = BASE_CSS;
  to.head.appendChild(base);
}

/** 注入 / 替换一段具名样式（用于主题 token）。 */
function injectStyle(doc: Document, id: string, css: string): void {
  const existing = doc.head.querySelector(`[data-loom-preview="${id}"]`);
  if (existing) existing.remove();
  if (!css) return;
  const style = doc.createElement("style");
  style.setAttribute("data-loom-preview", id);
  style.textContent = css;
  doc.head.appendChild(style);
}

export function PreviewFrame({
  children,
  width,
  height,
  zoom = 1,
  css,
  onBlockSelect,
  className,
}: PreviewFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = useState<Document | null>(null);

  // 用 ref 持有最新回调：这样点击监听只需在 attach 时绑定一次，
  // 不会因为父组件重渲染导致反复解绑/绑定。
  const selectRef = useRef(onBlockSelect);
  selectRef.current = onBlockSelect;
  const boundDocRef = useRef<Document | null>(null);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    let cancelled = false;

    const attach = () => {
      if (cancelled) return;
      const target = iframe.contentDocument;
      if (!target) return;
      syncStyles(document, target);

      // 点击选中：监听器注册在 iframe 的 document 上，
      // iframe 本身没有 allow-scripts，但父文档的脚本可以直接操作它。
      if (boundDocRef.current !== target) {
        boundDocRef.current = target;
        target.addEventListener("click", (event) => {
          const el = (event.target as HTMLElement | null)?.closest?.(
            "[data-loom-block]",
          );
          const id = el?.getAttribute("data-loom-block");
          if (id) selectRef.current?.(id);
        });
      }

      setDoc(target);
    };

    // about:blank 通常已经 ready，直接尝试一次；同时监听 load 兜底。
    attach();
    iframe.addEventListener("load", attach);
    return () => {
      cancelled = true;
      iframe.removeEventListener("load", attach);
    };
  }, []);

  // 主题变化：只替换这一段样式，不动已克隆的 Tailwind。
  useEffect(() => {
    if (!doc) return;
    injectStyle(doc, "theme", css ?? "");
  }, [doc, css]);

  return (
    <div
      className={cn("relative", className)}
      style={{ width: width * zoom, height: height * zoom }}
    >
      <iframe
        ref={iframeRef}
        title="工件预览"
        sandbox="allow-same-origin"
        className="block border-0 bg-white"
        style={{
          width,
          height,
          transform: `scale(${zoom})`,
          transformOrigin: "top left",
        }}
      />
      {doc ? createPortal(children, doc.body) : null}
    </div>
  );
}
