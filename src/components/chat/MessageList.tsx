"use client";

import { useEffect, useRef } from "react";
import { MessageBubble } from "./MessageBubble";
import type { PatchBlockFn } from "@/lib/chat/block-patch";
import type { ChatMessage } from "@/lib/chat/types";

/**
 * 对话流容器：只渲染"已有消息"。空状态由父组件（ChatPanel）决定是否展示。
 *
 *   - 居中宽度 max-w-3xl，左右留白，符合"对话优先"风格。
 *   - 自动滚动到底：新消息或流式 delta 触发；只在消息数 > 1 时用平滑滚动避免抖动。
 */
export function MessageList({
  messages,
  isStreaming,
  onPatchBlock,
}: {
  messages: ChatMessage[];
  isStreaming: boolean;
  /** 就地编辑块：透传给气泡，气泡会把自己的 messageId 绑进去。 */
  onPatchBlock?: PatchBlockFn;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      bottomRef.current?.scrollIntoView({
        behavior: messages.length > 1 ? "smooth" : "auto",
        block: "end",
      });
    });
    return () => cancelAnimationFrame(id);
  }, [messages.length, isStreaming]);

  if (messages.length === 0) return null;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 py-6">
      {messages.map((m) => (
        <MessageBubble key={m.id} message={m} onPatchBlock={onPatchBlock} />
      ))}
      <div ref={bottomRef} />
    </div>
  );
}