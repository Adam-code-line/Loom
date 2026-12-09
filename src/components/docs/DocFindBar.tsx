"use client";

import type { RefObject } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";

/**
 * 富文本查找替换条（D2）。
 *
 * 位置固定在编辑器顶部（工具条下方），不遮正文；Esc 关闭并把焦点还给正文。
 * 源码模式不渲染它——CodeMirror 自带搜索面板，两套入口不并排出现。
 *
 * 计数用 `aria-live`：命中数变化对读屏用户是"搜索结果更新"，应当被念出来。
 */
export function DocFindBar({
  query,
  replace,
  caseSensitive,
  activeIndex,
  total,
  inputRef,
  onQueryChange,
  onReplaceChange,
  onToggleCase,
  onPrev,
  onNext,
  onReplaceOne,
  onReplaceAll,
  onClose,
}: {
  query: string;
  replace: string;
  caseSensitive: boolean;
  /** 当前命中下标（0 起）；没有命中为 -1。 */
  activeIndex: number;
  total: number;
  inputRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (value: string) => void;
  onReplaceChange: (value: string) => void;
  onToggleCase: () => void;
  onPrev: () => void;
  onNext: () => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}) {
  return (
    <div className="sticky top-[calc(var(--doc-sticky-top,3.5rem)+3rem)] z-20 mb-2 rounded-lg border border-foreground/12 bg-card px-2 py-1.5 shadow-panel print:hidden">
      <div className="flex flex-wrap items-center gap-1.5">
        <Search className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (event.shiftKey) onPrev();
              else onNext();
            }
          }}
          placeholder="查找…"
          aria-label="查找内容"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-md border border-foreground/12 bg-background/60 px-2 py-1 text-xs text-foreground outline-none transition focus:border-primary/60"
        />
        <span
          className="min-w-[3.5rem] shrink-0 text-center text-2xs tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {total > 0 ? `${activeIndex + 1} / ${total}` : query ? "0 / 0" : ""}
        </span>
        <button
          type="button"
          onClick={onPrev}
          disabled={total === 0}
          title="上一个（Shift+Enter）"
          aria-label="上一个匹配"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-foreground/12 bg-card text-muted-foreground transition hover:text-foreground disabled:opacity-40"
        >
          <ChevronUp className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onNext}
          disabled={total === 0}
          title="下一个（Enter）"
          aria-label="下一个匹配"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-foreground/12 bg-card text-muted-foreground transition hover:text-foreground disabled:opacity-40"
        >
          <ChevronDown className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onToggleCase}
          aria-pressed={caseSensitive}
          title={caseSensitive ? "区分大小写（已开）" : "区分大小写（已关）"}
          className={`shrink-0 rounded-md border px-1.5 py-1 text-2xs font-medium transition ${
            caseSensitive
              ? "border-brand/50 bg-brand/10 text-foreground"
              : "border-foreground/12 bg-card text-muted-foreground hover:text-foreground"
          }`}
        >
          Aa
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭查找"
          title="关闭（Esc）"
          className="ml-auto inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-5">
        <input
          value={replace}
          onChange={(event) => onReplaceChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onClose();
            } else if (event.key === "Enter") {
              event.preventDefault();
              onReplaceOne();
            }
          }}
          placeholder="替换为…"
          aria-label="替换内容"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-md border border-foreground/12 bg-background/60 px-2 py-1 text-xs text-foreground outline-none transition focus:border-primary/60"
        />
        <button
          type="button"
          onClick={onReplaceOne}
          disabled={total === 0}
          className="shrink-0 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:opacity-40"
        >
          替换
        </button>
        <button
          type="button"
          onClick={onReplaceAll}
          disabled={total === 0}
          className="shrink-0 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:opacity-40"
        >
          全部替换
        </button>
      </div>
    </div>
  );
}
