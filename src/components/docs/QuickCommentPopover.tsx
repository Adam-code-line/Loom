"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Loader2, MessageSquare, X } from "lucide-react";

import { MentionTextarea } from "./MentionTextarea";

/**
 * 块旁快捷评论浮层（§5.1 飞书/语雀形态）：点悬停块的 💬，在块旁就地弹出
 * 输入浮层，发表后评论直接带上锚点——不用每次跳到页面底部的评论面板。
 * 面板仍保留为"看全部评论"的入口（顶栏按钮）。
 *
 * 动画复用全局 `panel-pop`（从这里长出来，无退出动画——关闭是瞬时的）。
 */
export function QuickCommentPopover({
  top,
  seq,
  hint,
  mentionOptions,
  onPost,
  onClose,
}: {
  /** wrapper 相对的块顶位置（与悬停 💬 按钮同一坐标系）。 */
  top: number;
  /** 锚定的块 seq；对位失败为 null（整篇评论），浮层里如实显示。 */
  seq: number | null;
  /** 展示位置线索（发表块的归一化文本）：旁注行挂回这一块用。 */
  hint?: string;
  mentionOptions: Array<{ id: string; label: string }>;
  /**
   * 发表（DocEditor 提供：POST 评论 + 刷新面板数据源）。锚点三元组 +
   * hint 在调用方拼装——浮层只管 UI。抛错时浮层保留并显示错误。
   */
  onPost: (
    body: string,
    mentions: string[],
    seq: number | null,
    hint?: string,
  ) => Promise<void>;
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
      await onPost(text, [...mentions], seq, hint);
      setPosted(true);
      timerRef.current = window.setTimeout(onClose, 1400);
    } catch (e) {
      setError(e instanceof Error ? e.message : "评论发送失败");
      setPosting(false);
    }
  }

  return (
    <div
      ref={rootRef}
      style={{ top }}
      className="panel-pop absolute right-2.5 z-30 w-72 rounded-xl border border-foreground/12 bg-card p-3 shadow-panel-lg max-lg:w-64 print:hidden"
      role="dialog"
      aria-label="快捷评论"
    >
      {posted ? (
        <p className="flex items-center gap-1.5 py-1 text-xs text-foreground">
          <Check className="size-3.5 text-brand" />
          已发表{seq !== null ? ` · 锚定到第 ${seq + 1} 块` : null}
        </p>
      ) : (
        <>
          <div className="mb-1.5 flex items-center gap-1.5">
            <MessageSquare className="size-3 text-brand" />
            {seq !== null ? (
              <span className="rounded-md border border-brand/40 bg-brand/10 px-2 py-0.5 text-[11px] text-foreground">
                锚定到第 {seq + 1} 块
              </span>
            ) : (
              <span className="text-[11px] text-muted-foreground">整篇评论</span>
            )}
            <button
              type="button"
              onClick={onClose}
              title="关闭"
              className="ml-auto rounded-md p-0.5 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
            >
              <span className="sr-only">关闭快捷评论</span>
              <X className="size-3.5" />
            </button>
          </div>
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
            placeholder={
              seq !== null
                ? "评论这一段…（@ 提及协作者，Ctrl+⏎ 发送）"
                : "评论这篇文档…（@ 提及协作者，Ctrl+⏎ 发送）"
            }
            className="w-full rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-1.5 text-sm text-foreground outline-none transition focus:border-primary/60"
          />
          <div className="mt-1.5 flex items-center gap-2">
            <span className="text-[10px] text-muted-foreground/70">Ctrl+⏎ 发送</span>
            {error ? <span className="text-[10px] text-destructive">{error}</span> : null}
            <button
              type="button"
              onClick={() => void post()}
              disabled={posting || !draft.trim()}
              className="ml-auto inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-background/60 px-2.5 py-1 text-[11px] font-medium text-foreground transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-50"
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
