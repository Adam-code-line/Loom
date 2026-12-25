"use client";

import { useEffect, useRef, useState } from "react";
import { markdown } from "@codemirror/lang-markdown";
import { search } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { basicSetup, EditorView } from "codemirror";

const INDENT = "  ";

/**
 * 源码模式 Ctrl+F 的中文文案（D2 收尾）。
 *
 * CodeMirror 的搜索面板本身是英文硬编码文案，但它提供了 `EditorState.phrases`
 * 翻译层；这里只翻译搜索面板用到的短语，不改结构、不重写面板。
 */
const SEARCH_PHRASES: Record<string, string> = {
  Find: "查找",
  Replace: "替换为",
  next: "下一个",
  previous: "上一个",
  all: "全选匹配",
  "match case": "区分大小写",
  regexp: "正则",
  "by word": "全词匹配",
  replace: "替换",
  "replace all": "全部替换",
  close: "关闭",
  "Go to line": "跳转到行",
  go: "跳转",
};

/** [[ 补全候选（文档阅读页传 owner 库的标题清单，已剔除本文档自己）。 */
export interface LinkTarget {
  id: string;
  title: string;
}

/** `/` 命令候选（编辑器升级方案 P1 §6.1）：与 InsertBlockMenu 同一数据源。 */
export interface SlashItem {
  label: string;
  markdown: string;
}

/** 弹层状态：query 起点 + 过滤后的候选 + 键盘选中项 + 弹层坐标。 */
interface CompletionState {
  from: number;
  query: string;
  candidates: LinkTarget[];
  active: number;
  x: number;
  y: number;
}

/** `/` 命令弹层状态（与双链补全同构，但候选与插入行为不同）。 */
interface SlashState {
  /** 要被替换掉的 "/" 的位置（含斜杠）。 */
  from: number;
  query: string;
  candidates: SlashItem[];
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
 * ## 弹层补全（[[ 双链 + / 命令，自实现）
 *
 * `@codemirror/autocomplete` 不是直接依赖（pnpm 严格模式拿不到传递依赖），
 * 两个弹层都走同一套自实现：updateListener 检测光标前缀 → React 弹层列候选；
 * keydown 里接管 ↑↓/Enter/Esc。**弹层渲染和键盘都走 ref 镜像**——view 只建
 * 一次，闭包里不能读 state，读 ref。
 *
 * ## 排障记录（2026-12-01"源码模式保存失效"）
 *
 * P3 重写本文件时 updateListener 只剩 refreshCompletion，**docChanged →
 * onChange 的转发被弄丢了**：源码模式打字不触发保存，内容只活在内存里，
 * 刷新即丢——这正是"保存不方便"体感的真凶之一。转发已恢复，且由
 * `verify/doc-editor-source.test.tsx` 锁死（docChanged 必须触发 onChange）。
 */
export function MarkdownSourceEditor({
  value,
  onChange,
  ariaLabel = "文档源码",
  linkTargets,
  slashItems,
  fill = false,
}: {
  value: string;
  onChange: (next: string) => void;
  ariaLabel?: string;
  /** [[ 补全候选；不传 = 补全关闭（对话区没有这个概念）。 */
  linkTargets?: LinkTarget[];
  /** `/` 命令候选；不传 = / 菜单关闭。 */
  slashItems?: SlashItem[];
  /**
   * 高度口径：
   *   - false（默认，文档页）：固定 `min(70vh,560px)`，源码模式是"看一段改一段"；
   *   - true（右栏内嵌编辑）：撑满父容器，与预览态正文同高，内部自己滚。
   */
  fill?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  /** 回调走 ref：否则父组件每次重渲染都要重建编辑器。 */
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const targetsRef = useRef(linkTargets);
  targetsRef.current = linkTargets;
  const slashItemsRef = useRef(slashItems);
  slashItemsRef.current = slashItems;

  const [completion, setCompletion] = useState<CompletionState | null>(null);
  const completionRef = useRef<CompletionState | null>(null);
  const setCompletionBoth = (next: CompletionState | null) => {
    completionRef.current = next;
    setCompletion(next);
  };

  const [slash, setSlash] = useState<SlashState | null>(null);
  const slashRef = useRef<SlashState | null>(null);
  const setSlashBoth = (next: SlashState | null) => {
    slashRef.current = next;
    setSlash(next);
  };

  /** 光标前的文本是否处于 `[[query` 状态（返回 query 起点 = "[[" 之后）。 */
  function wikiQueryBefore(view: EditorView): number | null {
    const cursor = view.state.selection.main.head;
    const text = view.state.doc.sliceString(Math.max(0, cursor - MAX_QUERY_LEN - 2), cursor);
    const m = text.match(/\[\[([^\]\n]*)$/);
    return m ? cursor - m[1].length : null;
  }

  /**
   * 光标是否在行首的 `/query` 里（P1 §6.1）。返回要替换的 "/" 的位置。
   * 只认行首（允许前导空白）——正文中间的 `/` 是普通字符（比如 URL）。
   */
  function slashQueryBefore(view: EditorView): { from: number; query: string } | null {
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    if (head < line.from) return null;
    const before = line.text.slice(0, head - line.from);
    const m = before.match(/^(\s*)\/(\S*)$/);
    if (!m) return null;
    return { from: line.from + m[1].length + 1, query: m[2] };
  }

  /** 弹层坐标：光标视口坐标换算成编辑器容器内的局部坐标。 */
  function anchorAt(view: EditorView): { x: number; y: number } | null {
    const coords = view.coordsAtPos(view.state.selection.main.head);
    const host = hostRef.current;
    if (!coords || !host) return null;
    const rect = host.getBoundingClientRect();
    return { x: coords.left - rect.left, y: coords.bottom - rect.top + 4 };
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
    const anchor = anchorAt(view);
    if (!anchor) {
      if (completionRef.current) setCompletionBoth(null);
      return;
    }
    const prev = completionRef.current;
    setCompletionBoth({
      from,
      query,
      candidates,
      // 翻页过滤时选中项尽量不跳（同前一个候选则保持 active）。
      active: prev && prev.candidates[prev.active] === candidates[prev.active] ? prev.active : 0,
      x: anchor.x,
      y: anchor.y,
    });
  }

  function refreshSlash(view: EditorView) {
    const items = slashItemsRef.current;
    if (!items || items.length === 0) {
      if (slashRef.current) setSlashBoth(null);
      return;
    }
    const hit = slashQueryBefore(view);
    if (!hit) {
      if (slashRef.current) setSlashBoth(null);
      return;
    }
    const query = hit.query.toLowerCase();
    const candidates = items
      .filter((it) => it.label.toLowerCase().includes(query))
      .slice(0, MAX_CANDIDATES);
    if (candidates.length === 0) {
      if (slashRef.current) setSlashBoth(null);
      return;
    }
    const anchor = anchorAt(view);
    if (!anchor) {
      if (slashRef.current) setSlashBoth(null);
      return;
    }
    const prev = slashRef.current;
    setSlashBoth({
      from: hit.from,
      query: hit.query,
      candidates,
      active:
        prev && prev.candidates[prev.active] === candidates[prev.active] ? prev.active : 0,
      x: anchor.x,
      y: anchor.y,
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

  function applySlash(view: EditorView, state: SlashState, index: number) {
    const item = state.candidates[index];
    if (!item) return;
    const cursor = view.state.selection.main.head;
    view.dispatch({
      // 把 "/xxx" 整段替换成块骨架；骨架自带围栏，写坏也有源码出口。
      changes: { from: state.from - 1, to: cursor, insert: item.markdown },
      selection: { anchor: state.from - 1 + item.markdown.length },
    });
    setSlashBoth(null);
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
        // 搜索面板：中文文案 + 固定在编辑器顶部（与富文本查找条同一位置口径）。
        EditorState.phrases.of(SEARCH_PHRASES),
        search({ top: true }),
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
          if (update.docChanged || update.selectionSet) {
            // 两个弹层互斥：[[ 与 / 不会同时处于激活前缀。
            refreshSlash(view);
            refreshCompletion(view);
          }
        }),
        EditorView.domEventHandlers({
          keydown(event, v) {
            // 弹层键位优先于缩进处理（/ 菜单与 [[ 补全同构，先到先管）。
            const s = slashRef.current;
            if (s && !event.ctrlKey && !event.metaKey && !event.altKey) {
              if (event.key === "Escape") {
                setSlashBoth(null);
                return true;
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSlashBoth({ ...s, active: (s.active + 1) % s.candidates.length });
                return true;
              }
              if (event.key === "ArrowUp") {
                event.preventDefault();
                setSlashBoth({
                  ...s,
                  active: (s.active - 1 + s.candidates.length) % s.candidates.length,
                });
                return true;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                applySlash(v, s, s.active);
                return true;
              }
            }
            const comp = completionRef.current;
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
    <div className={fill ? "relative h-full" : "relative"}>
      <div
        ref={hostRef}
        className={
          fill
            ? "loom-source-editor h-full overflow-hidden rounded-xl border border-foreground/12 bg-card transition focus-within:border-primary/50"
            : "loom-source-editor mt-4 h-[min(70vh,560px)] overflow-hidden rounded-xl border border-foreground/12 bg-card transition focus-within:border-primary/50"
        }
      />
      {slash ? (
        <ul
          role="listbox"
          aria-label="插入块命令"
          className="absolute z-20 max-h-56 w-64 overflow-y-auto rounded-lg border border-foreground/12 bg-card py-1 shadow-panel-lg"
          style={{ left: Math.max(0, slash.x), top: slash.y }}
        >
          {slash.candidates.map((it, i) => (
            <li key={it.label}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  const view = viewRef.current;
                  if (view) applySlash(view, slash, i);
                }}
                className={`block w-full truncate px-3 py-1.5 text-left text-xs transition ${
                  i === slash.active
                    ? "bg-primary/10 text-foreground"
                    : "text-muted-foreground hover:bg-foreground/[0.04]"
                }`}
              >
                {it.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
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
