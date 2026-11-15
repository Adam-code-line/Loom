"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Square, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * 底部输入栏：textarea + 发送/停止按钮 + 清空按钮。
 *
 *   - Enter 发送，Shift+Enter 换行（与主流 IM 一致）。
 *   - 流式生成中：发送按钮变成"停止"按钮（红色图标但走次要色，避免主题色滥用）。
 *   - 自适应高度（最多 8 行），超过则内部滚动。
 *   - 输入受控，父组件拿到 sendMessage / stop / reset。
 *   - `draft`：外部注入的草稿（块的追问走这里，见 ChatPanel 注释）——
 *     到达时填进输入框**等用户确认**，不自动发送。
 */
export function InputBar({
  disabled,
  isStreaming,
  onSend,
  onStop,
  onReset,
  draft,
}: {
  disabled?: boolean;
  isStreaming: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  onReset: () => void;
  /** 块追问注入的草稿；nonce 变化即注入一次（同文案重复点击也能生效）。 */
  draft?: { text: string; nonce: number };
}) {
  const [text, setText] = useState("");
  const taRef = useRef<HTMLTextAreaElement>(null);

  // 每次流式状态切换后自动聚焦，方便连续追问。
  useEffect(() => {
    if (!isStreaming) taRef.current?.focus();
  }, [isStreaming]);

  // 块追问到达：填入输入框而非发送。用户已经打了字就追加（换行隔开），
  // 不覆盖——草稿是替用户拟好的话，不是抢走正在写的话。
  useEffect(() => {
    if (!draft) return;
    setText((prev) => {
      const base = prev.trim();
      return base ? `${base}\n\n${draft.text}` : draft.text;
    });
    taRef.current?.focus();
  }, [draft]);

  function submit() {
    const trimmed = text.trim();
    if (!trimmed || isStreaming) return;
    onSend(trimmed);
    setText("");
  }

  return (
    <div className="bar-surface border-t border-foreground/[0.08]">
      <div className="mx-auto flex w-full max-w-3xl items-end gap-2 px-4 py-3">
        <Button
          variant="ghost"
          size="icon"
          type="button"
          onClick={onReset}
          title="清空当前对话"
          className="text-muted-foreground hover:text-foreground"
        >
          <RotateCcw className="size-4" />
        </Button>
        <textarea
          ref={taRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={1}
          placeholder="发消息……（Enter 发送，Shift+Enter 换行）"
          disabled={disabled}
          className="max-h-48 flex-1 resize-none rounded-xl border border-foreground/12 bg-card px-3 py-2.5 text-sm leading-relaxed text-foreground shadow-panel outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
        />
        {isStreaming ? (
          <Button
            type="button"
            variant="outline"
            onClick={onStop}
            className="gap-2"
            title="停止生成"
          >
            <Square className="size-4 fill-current" />
            <span>停止</span>
          </Button>
        ) : (
          <Button
            type="button"
            onClick={submit}
            disabled={!text.trim() || disabled}
            className="gap-2"
          >
            <span>发送</span>
            <ArrowRight className="size-4" />
          </Button>
        )}
      </div>
    </div>
  );
}