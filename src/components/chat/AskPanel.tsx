"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, Send, X } from "lucide-react";

/**
 * 追问面板：气泡旁的锚定浮层，替代"复制 AI 回答 → 粘去输入栏"的手工流程。
 *
 * 与编辑面板（BlockEditPanel）共用同一套位置与并排布局（块容器上的
 * `.block-aside` 标记类驱动气泡左移），面板本身就是确认环节：
 * 引用预填好、用户补一句问题、点发送即发——不再经输入栏。
 *
 * 引用分两档：
 *   - 块级：贴块的当前版本（就地编辑过的引用的就是新版——对话历史里
 *     那份可能已经过时，贴当前版本才准确）；
 *   - 整段：不贴全文。上一轮问答本来就在对话历史里，每次发送都会带上，
 *     再贴一遍只是浪费 token；引用的语义由一句引导语承担。
 *
 * 剪贴板式引用的旧方案（复制粘贴）在这里彻底消失：用户看到的引用是
 * 只读折叠区，展开可核对，平时收起不占地。
 */

const TEXTAREA_CLASS =
  "w-full resize-y rounded-lg border border-foreground/12 bg-background px-2.5 py-2 text-xs leading-relaxed text-foreground outline-none transition placeholder:text-muted-foreground focus:border-foreground/30";

export function AskPanel({
  /** 引用引导语（含块原文，若有）。发送时与问题拼成一条消息。 */
  quote,
  /** 引用摘要：面板标题旁的一行说明（如「表格」块）。 */
  quoteLabel,
  busy = false,
  onSend,
  onClose,
}: {
  quote: string;
  quoteLabel: string;
  busy?: boolean;
  onSend: (prompt: string) => void;
  onClose: () => void;
}) {
  const [question, setQuestion] = useState("");
  const [showQuote, setShowQuote] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // 打开即聚焦：面板是瞬态的，焦点进来用户可以直接打字。
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  function send() {
    const q = question.trim();
    if (!q || busy) return;
    onSend(`${quote}\n\n${q}`);
    onClose();
  }

  return (
    <div className="flex min-h-0 flex-col p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">追问 · {quoteLabel}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭追问面板"
          className="rounded p-0.5 text-muted-foreground transition hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {/* 引用折叠区：默认收起（一行摘要），展开核对原文。 */}
      <button
        type="button"
        onClick={() => setShowQuote((v) => !v)}
        className="mb-2 flex w-full items-center gap-1 rounded-md bg-muted/40 px-2 py-1 text-left text-[11px] text-muted-foreground transition hover:text-foreground"
      >
        {showQuote ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
        已引用{quoteLabel}（点击{showQuote ? "收起" : "查看"}）
      </button>
      {showQuote ? (
        <pre className="mb-2 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-foreground/10 bg-muted/30 p-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
          {quote}
        </pre>
      ) : null}

      <textarea
        ref={inputRef}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => {
          // Esc 关闭；Ctrl/Cmd+Enter 直接发送（与输入栏的 Enter 发送对齐）
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            send();
          }
        }}
        rows={4}
        placeholder="想追问什么？（Ctrl+Enter 发送）"
        className={TEXTAREA_CLASS}
      />

      <div className="mt-2.5 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition hover:text-foreground"
        >
          取消
        </button>
        <button
          type="button"
          onClick={send}
          disabled={!question.trim() || busy}
          title={busy ? "正在生成中，稍等这一轮结束" : "发送追问"}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {busy ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />}
          发送
        </button>
      </div>
    </div>
  );
}
