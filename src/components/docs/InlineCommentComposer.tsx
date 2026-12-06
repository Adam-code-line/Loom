"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Loader2, MessageSquare, X } from "lucide-react";

import { MentionTextarea } from "./MentionTextarea";

/**
 * 内联评论输入（块旁 / 选区旁共用）。
 *
 * 只负责输入与发送 UI：锚点展示由 `anchor` 决定，发表逻辑由 `onSubmit`
 * 提供——调用方决定这次评论挂到哪一块/哪段文字上。面板仍保留为"看全部
 * 评论"的入口。
 */
export type InlineComposerPlacement =
  | { mode: "absolute"; top: number }
  | { mode: "fixed"; top: number; left: number };

export interface InlineComposerAnchor {
  /** 锚点标签（"代码块" / "一段文字" / "锚定到第 3 块"）；null = 整篇。 */
  label: string | null;
  /** 选中的引文（可选，展示用）。 */
  quote?: string;
}

export function InlineCommentComposer({
  placement,
  anchor,
  mentionOptions,
  placeholder,
  onSubmit,
  onClose,
}: {
  placement: InlineComposerPlacement;
  anchor: InlineComposerAnchor;
  mentionOptions: Array<{ id: string; label: string }>;
  placeholder?: string;
  onSubmit: (body: string, mentions: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState("");
  const [mentions, setMentions] = useState<Set<string>>(new Set());
  const [posting, setPosting] = useState(false);
  const [posted, setPosted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 点击浮层外关闭（mousedown 判定，避免与候选项的 onMouseDown 抢）。
  useEffect(() => {
    function onDocMouseDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onClose();
      }
    }
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [onClose]);

  // 发表成功后的收起定时器：卸载时清掉，防 onClose 打在已卸载组件上。
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function post() {
    const text = draft.trim();
    if (!text || posting || posted) return;
    setPosting(true);
    setError(null);
    try {
      await onSubmit(text, [...mentions]);
      setPosted(true);
      timerRef.current = window.setTimeout(onClose, 1400);
    } catch (e) {
      setError(e instanceof Error ? e.message : "评论发送失败");
      setPosting(false);
    }
  }

  const style =
    placement.mode === "fixed"
      ? { top: placement.top, left: placement.left }
      : { top: placement.top, right: "0.625rem" };
  const positionClass = placement.mode === "fixed" ? "fixed" : "absolute";
  const defaultPlaceholder = anchor.label
    ? "评论这一段…（@ 提及协作者，Ctrl+⏎ 发送）"
    : "评论这篇文档…（@ 提及协作者，Ctrl+⏎ 发送）";

  return (
    <div
      ref={rootRef}
      style={style}
      className={`panel-pop ${positionClass} z-40 w-72 max-w-[calc(100vw-1rem)] rounded-xl border border-foreground/12 bg-card p-3 shadow-panel-lg max-lg:w-64 print:hidden`}
      role="dialog"
      aria-label="评论"
    >
      {posted ? (
        <p className="flex items-center gap-1.5 py-1 text-xs text-foreground">
          <Check className="size-3.5 text-brand" />
          已发表{anchor.label ? ` · ${anchor.label}` : null}
        </p>
      ) : (
        <>
          <div className="mb-1.5 flex items-center gap-1.5">
            <MessageSquare className="size-3 shrink-0 text-brand" />
            {anchor.label ? (
              <span className="rounded-md border border-brand/40 bg-brand/10 px-2 py-0.5 text-2xs text-foreground">
                {anchor.label}
              </span>
            ) : (
              <span className="text-2xs text-muted-foreground">整篇评论</span>
            )}
            <button
              type="button"
              onClick={onClose}
              title="关闭"
              className="ml-auto rounded-md p-0.5 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
            >
              <span className="sr-only">关闭评论</span>
              <X className="size-3.5" />
            </button>
          </div>
          {anchor.quote ? (
            <p className="mb-1.5 truncate rounded-md bg-muted/50 px-2 py-1 text-2xs text-muted-foreground">
              「{anchor.quote}」
            </p>
          ) : null}
          <MentionTextarea
            value={draft}
            onChange={setDraft}
            mentionOptions={mentionOptions}
            onMentionAdd={(id) => setMentions((set) => new Set(set).add(id))}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void post();
              // Esc（@ 弹层没开时透传到这里）关浮层。
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
            autoFocus
            rows={3}
            placeholder={placeholder ?? defaultPlaceholder}
            className="w-full rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-1.5 text-sm text-foreground outline-none transition focus:border-primary/60"
          />
          <div className="mt-1.5 flex items-center gap-2">
            <span className="text-3xs text-muted-foreground/70">Ctrl+⏎ 发送</span>
            {error ? <span className="text-3xs text-destructive">{error}</span> : null}
            <button
              type="button"
              onClick={() => void post()}
              disabled={posting || !draft.trim()}
              className="ml-auto inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-background/60 px-2.5 py-1 text-2xs font-medium text-foreground transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-50"
            >
              {posting ? <Loader2 className="size-3 animate-spin" /> : null}
              发送
            </button>
          </div>
        </>
      )}
    </div>
  );
}
