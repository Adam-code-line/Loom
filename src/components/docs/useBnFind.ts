"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { FindMatch } from "@/lib/documents/find-text";

import { collectFindMatches, findPlugin, findPluginKey, selectFindMatch, writeFindState } from "./bn-find";
import { getBnPluginHost } from "./bn-plugin-host";
import type { LiveEditor } from "./blocknote-schema";

/**
 * 富文本查找替换的控制器（D2）。
 *
 * 状态分两层：React 状态（查找条 UI 的 query/replace/计数）与 ProseMirror
 * 插件状态（命中高亮）。两者通过 `writeFindState` 单向同步，文档内容本身
 * 在查找阶段一个字符都不改。
 *
 * 快捷键：Cmd/Ctrl+F 打开；Enter 下一个、Shift+Enter 上一个；Esc 关闭并
 * 把焦点还给正文。源码模式不挂这个 hook（CodeMirror 自带搜索）。
 */
export function useBnFind(editor: LiveEditor) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [replace, setReplace] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matches, setMatches] = useState<FindMatch[]>([]);
  const [active, setActive] = useState(-1);

  const inputRef = useRef<HTMLInputElement>(null);
  const openRef = useRef(open);
  openRef.current = open;

  /** 注册插件（只做 decoration，不改文档）。 */
  useEffect(() => {
    const host = getBnPluginHost(editor);
    if (!host) return;
    host.registerPlugin(findPlugin);
    return () => {
      host.unregisterPlugin(findPluginKey);
    };
  }, [editor]);

  /**
   * 按当前 query 重新扫描并写回高亮。
   * `scroll` 只在新开查找或切换大小写时用：每敲一个字母就滚动会打断输入。
   */
  const refresh = useCallback(
    (options?: { scroll?: boolean; keepActiveAt?: number }) => {
      // 组件级测试/未挂载视图时 prosemirrorView 可能还不存在：查找整体跳过，
      // 不把"编辑器还没 ready"变成页面崩溃。
      const view = editor.prosemirrorView as typeof editor.prosemirrorView | undefined;
      if (!view) return;
      const next = collectFindMatches(view.state.doc, query, caseSensitive);
      const nextActive =
        next.length === 0
          ? -1
          : Math.max(0, Math.min(options?.keepActiveAt ?? 0, next.length - 1));
      setMatches(next);
      setActive(nextActive);
      writeFindState(view, { query, caseSensitive, matches: next, active: nextActive });
      if (options?.scroll && nextActive >= 0) selectFindMatch(view, next[nextActive]);
    },
    [editor, query, caseSensitive],
  );

  /** 打开/切 query/切大小写时刷新；打开时跳到第一条。 */
  useEffect(() => {
    if (!open) return;
    refresh({ scroll: true });
  }, [open, query, caseSensitive, refresh]);

  /** 文档变化（含替换）后刷新计数；不强制滚动，避免打断正在输入的用户。 */
  useEffect(() => {
    if (!open) return;
    return editor.onChange(() => refresh());
  }, [open, editor, refresh]);

  /** 关闭时清掉高亮。 */
  useEffect(() => {
    if (open) return;
    const view = editor.prosemirrorView as typeof editor.prosemirrorView | undefined;
    if (view) writeFindState(view, { query: "", matches: [], active: -1 });
  }, [open, editor]);

  const openBar = useCallback(() => {
    setOpen(true);
    // 等查找条挂载后再聚焦并全选，Cmd+F 第二次按下可以直接换词。
    requestAnimationFrame(() => inputRef.current?.select());
  }, []);

  const closeBar = useCallback(() => {
    setOpen(false);
    // Esc 关闭后焦点回到正文（否则读屏/键盘用户会停在已卸载的输入框上）。
    (editor.prosemirrorView as typeof editor.prosemirrorView | undefined)?.focus();
  }, [editor]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openBar();
        return;
      }
      if (event.key === "Escape" && openRef.current) {
        event.preventDefault();
        closeBar();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [openBar, closeBar]);

  const go = useCallback(
    (delta: number) => {
      if (matches.length === 0) return;
      const view = editor.prosemirrorView as typeof editor.prosemirrorView | undefined;
      if (!view) return;
      const next = (active + delta + matches.length) % matches.length;
      setActive(next);
      writeFindState(view, { active: next });
      selectFindMatch(view, matches[next]);
    },
    [active, editor, matches],
  );

  const replaceOne = useCallback(() => {
    const target = matches[active];
    if (!target) return;
    const view = editor.prosemirrorView as typeof editor.prosemirrorView | undefined;
    if (!view) return;
    view.dispatch(view.state.tr.insertText(replace, target.from, target.to).scrollIntoView());
    // 替换后文档长度可能变化，按新文档重算；尽量停在原下标附近。
    refresh({ keepActiveAt: active });
  }, [active, editor, matches, refresh, replace]);

  const replaceAll = useCallback(() => {
    if (matches.length === 0) return;
    const view = editor.prosemirrorView as typeof editor.prosemirrorView | undefined;
    if (!view) return;
    const transaction = view.state.tr;
    // 从后往前替换：前面的位置不会因为后面的文本长度变化而失效。
    for (let index = matches.length - 1; index >= 0; index -= 1) {
      transaction.insertText(replace, matches[index].from, matches[index].to);
    }
    view.dispatch(transaction);
    refresh({ keepActiveAt: 0 });
  }, [editor, matches, refresh, replace]);

  return {
    open,
    query,
    replace,
    caseSensitive,
    activeIndex: active,
    total: matches.length,
    inputRef,
    setQuery,
    setReplace,
    toggleCase: () => setCaseSensitive((value) => !value),
    openBar,
    closeBar,
    goPrev: () => go(-1),
    goNext: () => go(1),
    replaceOne,
    replaceAll,
  };
}
