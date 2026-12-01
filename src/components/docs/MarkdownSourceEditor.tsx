"use client";

import { useEffect, useRef, useState } from "react";
import { markdown } from "@codemirror/lang-markdown";
import { basicSetup, EditorView } from "codemirror";

const INDENT = "  ";

/** [[ 补全候选（文档阅读页传 owner 库的标题清单，已剔除本文档自己）。 */
export interface LinkTarget {
  id: string;
  title: string;
}

/** 弹层状态：query 起点（"[[" 之后）+ 过滤后的候选 + 键盘选中项。 */
interface CompletionState {
  from: number;
  query: string;
  candidates: LinkTarget[];
  active: number;
  x: number;
  y: number;
}

const MAX_CANDIDATES = 8;
const MAX_QUERY_LEN = 50;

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
 *
 * ## [[ 双链补全（P3）
 *
 * `@codemirror/autocomplete` 不是直接依赖（pnpm 严格模式拿不到传递依赖），
 * 补全用自实现：updateListener 检测光标前是否处于未闭合的 `[[…` 里 →
 * React 弹层列候选；keydown 里接管 ↑↓/Enter/Esc。**弹层渲染和键盘都走 ref
 * 镜像**——view 只建一次，闭包里不能读 state，读 ref。
 */
export function MarkdownSourceEditor({
  value,
  onChange,
  ariaLabel = "文档源码",
  linkTargets,
}: {
  value: string;
  onChange: (next: string) => void;
  ariaLabel?: string;
  /** [[ 补全候选；不传 = 补全关闭（对话区没有这个概念）。 */
  linkTargets?: LinkTarget[];
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  /** 回调走 ref：否则父组件每次重渲染都要重建编辑器。 */
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const targetsRef = useRef(linkTargets);
  targetsRef.current = linkTargets;

  const [completion, setCompletion] = useState<CompletionState | null>(null);
  const completionRef = useRef<CompletionState | null>(null);
  const setCompletionBoth = (next: CompletionState | null) => {
    completionRef.current = next;
    setCompletion(next);
  };

  /** 光标前的文本是否处于 `[[query` 状态（返回 query 起点 = "[[" 之后）。 */
  function wikiQueryBefore(view: EditorView): number | null {
    const cursor = view.state.selection.main.head;
    const text = view.state.doc.sliceString(Math.max(0, cursor - MAX_QUERY_LEN - 2), cursor);
    const m = text.match(/\[\[([^\]\n]*)$/);
    return m ? cursor - m[1].length : null;
  }

  function refreshCompletion(view: EditorView) {
    const targets = targetsRef.current;
    if (!targets || targets.length === 0) {
      if (completionRef.current) setCompletionBoth(null);
      return;
    }
    const from = wikiQueryBefore(view);
    if (from === null) {
      if (completionRef.current) setCompletionBoth(null);
      return;
    }
    const cursor = view.state.selection.main.head;
    const query = view.state.doc.sliceString(from, cursor).toLowerCase();
    const candidates = targets
      .filter((t) => t.title.toLowerCase().includes(query))
      .slice(0, MAX_CANDIDATES);
    if (candidates.length === 0) {
      if (completionRef.current) setCompletionBoth(null);
      return;
    }
    // 弹层跟随光标：coordsAtPos 是视口坐标，换算成编辑器容器内的局部坐标。
    const coords = view.coordsAtPos(cursor);
    const host = hostRef.current;
    if (!coords || !host) {
      if (completionRef.current) setCompletionBoth(null);
      return;
    }
    const rect = host.getBoundingClientRect();
    const prev = completionRef.current;
    setCompletionBoth({
      from,
      query,
      candidates,
      // 翻页过滤时选中项尽量不跳（同前一个候选则保持 active）。
      active: prev && prev.candidates[prev.active] === candidates[prev.active] ? prev.active : 0,
      x: coords.left - rect.left,
      y: coords.bottom - rect.top + 4,
    });
  }

  function applyCandidate(view: EditorView, state: CompletionState, index: number) {
    const target = state.candidates[index];
    if (!target) return;
    const cursor = view.state.selection.main.head;
    view.dispatch({
      changes: { from: state.from, to: cursor, insert: `${target.title}]]` },
      selection: { anchor: state.from + target.title.length + 2 },
    });
    setCompletionBoth(null);
    view.focus();
  }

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
          if (update.docChanged || update.selectionSet) refreshCompletion(view);
        }),
        EditorView.domEventHandlers({
          keydown(event, v) {
            const comp = completionRef.current;
            // 补全键位优先于缩进处理。
            if (comp && !event.ctrlKey && !event.metaKey && !event.altKey) {
              if (event.key === "Escape") {
                setCompletionBoth(null);
                return true;
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setCompletionBoth({ ...comp, active: (comp.active + 1) % comp.candidates.length });
                return true;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setCompletionBoth({
                  ...comp,
                  active: (comp.active - 1 + comp.candidates.length) % comp.candidates.length,
                });
                return true;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                applyCandidate(v, comp, comp.active);
                return true;
              }
            }
            if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return false;

            const { state } = v;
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
                  v.dispatch({ changes: { from: line.from, to: line.from + strip } });
                }
              } else if (range.from === indentEnd) {
                v.dispatch({ changes: { from: line.from, insert: INDENT } });
              } else {
                v.dispatch(state.replaceSelection(INDENT));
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
            if (changes.length > 0) v.dispatch({ changes });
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
    // 外层 relative：补全弹层的定位基准（CM 宿主自己被 CM 接管样式）。
    <div className="relative">
      <div
        ref={hostRef}
        className="mt-4 h-[min(70vh,560px)] overflow-hidden rounded-xl border border-foreground/12 bg-card transition focus-within:border-primary/50"
      />
      {completion ? (
        <ul
          role="listbox"
          aria-label="双链候选"
          className="absolute z-20 max-h-56 w-64 overflow-y-auto rounded-lg border border-foreground/12 bg-card py-1 shadow-panel-lg"
          style={{ left: Math.max(0, completion.x), top: completion.y }}
        >
          {completion.candidates.map((c, i) => (
            <li key={c.id}>
              <button
                type="button"
                // onMouseDown 防止点击先让 CM 失焦导致弹层关闭。
                onMouseDown={(e) => {
                  e.preventDefault();
                  const view = viewRef.current;
                  if (view) applyCandidate(view, completion, i);
                }}
                className={`block w-full truncate px-3 py-1.5 text-left text-xs transition ${
                  i === completion.active
                    ? "bg-primary/10 text-foreground"
                    : "text-muted-foreground hover:bg-foreground/[0.04]"
                }`}
              >
                {c.title}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
