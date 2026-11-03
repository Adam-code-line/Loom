"use client";

import { useEffect, useRef } from "react";
import { markdown } from "@codemirror/lang-markdown";
import { basicSetup, EditorView } from "codemirror";

const INDENT = "  ";

/**
 * 源码模式的编辑器内核（CodeMirror 6）。
 *
 * 换掉裸 `textarea` 的理由只有一个：**摩擦**。围栏、缩进、长文定位全靠手打，
 * 没有行号、没有高亮、没有查找替换，写两千字就是一路手痛。
 * CM6 只换来"打字体验"，**不碰内容模型**：value 仍是一整份 markdown 字符串，
 * 外面照旧 `update(content)` → 防抖自动保存，导出/版本/diff 一行都不用改。
 *
 * 三个刻意的取舍：
 * - 不装 `@codemirror/commands` 的 indentWithTab：Tab 自己处理。少一个直接依赖，
 *   缩进宽度也能跟项目统一成 2 空格；Shift+Tab 反缩进、多行选区整块缩进都覆盖。
 * - **受控但不逐字重设**：只有外部改了 value（回滚、撤销、换文档）才替换全文；
 *   用户输入时 `value === doc` 直接跳过，否则光标会被打回行首。
 * - 高度固定、内部滚动：源码模式是"看一段改一段"，随内容长高会把工具条顶出视口。
 *
 * 主题不用 CSS 变量：`--muted-foreground` 这类 token 是 Tailwind 的，
 * 在 CodeMirror 的注入样式里拿不到，用中性灰 + opacity 深浅色都能看。
 */
export function MarkdownSourceEditor({
  value,
  onChange,
  ariaLabel = "文档源码",
}: {
  value: string;
  onChange: (next: string) => void;
  ariaLabel?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  /** 回调走 ref：否则父组件每次重渲染都要重建编辑器。 */
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const view = new EditorView({
      doc: value,
      parent: host,
      extensions: [
        basicSetup,
        markdown(),
        EditorView.lineWrapping,
        EditorView.theme({
          "&": { height: "100%", backgroundColor: "transparent", color: "inherit", fontSize: "13px" },
          ".cm-scroller": {
            overflow: "auto",
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
            lineHeight: "1.75",
            padding: "10px 0",
          },
          ".cm-content": { caretColor: "currentColor" },
          ".cm-gutters": {
            backgroundColor: "transparent",
            border: "none",
            color: "inherit",
            opacity: "0.35",
          },
          ".cm-activeLine": { backgroundColor: "rgba(127, 127, 127, 0.07)" },
          ".cm-activeLineGutter": { backgroundColor: "transparent" },
          "&.cm-focused": { outline: "none" },
          "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
            { backgroundColor: "rgba(127, 127, 127, 0.22) !important" },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString());
        }),
        EditorView.domEventHandlers({
          keydown(event, view) {
            if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return false;

            const { state } = view;
            const range = state.selection.main;
            const shrink = event.shiftKey;

            // 单点选区：行首缩进整行，行中间插两个空格（和主流编辑器一致）。
            if (range.empty) {
              const line = state.doc.lineAt(range.from);
              const indentEnd = line.from + (line.text.length - line.text.trimStart().length);
              if (shrink) {
                const strip = line.text.startsWith(INDENT)
                  ? INDENT.length
                  : line.text.startsWith(" ")
                    ? 1
                    : 0;
                if (strip > 0) {
                  view.dispatch({ changes: { from: line.from, to: line.from + strip } });
                }
              } else if (range.from === indentEnd) {
                view.dispatch({ changes: { from: line.from, insert: INDENT } });
              } else {
                view.dispatch(state.replaceSelection(INDENT));
              }
              return true;
            }

            // 多行选区：逐行缩进 / 反缩进。
            const changes: { from: number; to?: number; insert?: string }[] = [];
            for (let pos = range.from; pos <= range.to; ) {
              const line = state.doc.lineAt(pos);
              if (shrink) {
                const strip = line.text.startsWith(INDENT)
                  ? INDENT.length
                  : line.text.startsWith(" ")
                    ? 1
                    : 0;
                if (strip > 0) changes.push({ from: line.from, to: line.from + strip });
              } else {
                changes.push({ from: line.from, insert: INDENT });
              }
              if (line.to >= range.to) break;
              pos = line.to + 1;
            }
            if (changes.length > 0) view.dispatch({ changes });
            return true;
          },
        }),
        EditorView.contentAttributes.of({
          "aria-label": ariaLabel,
          spellcheck: "false",
          autocapitalize: "off",
        }),
      ],
    });

    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // 只建一次；value 的后续变化交给下面的同步 effect。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    // 用户打字时两者相同，跳过；只有外部改写（回滚 / 撤销 / 换文档）才整体替换。
    if (current === value) return;
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }, [value]);

  return (
    <div
      ref={hostRef}
      className="mt-4 h-[min(70vh,560px)] overflow-hidden rounded-xl border border-foreground/12 bg-card transition focus-within:border-primary/50"
    />
  );
}
