"use client";

import { useEffect, useRef } from "react";
import { MessageBubble } from "./MessageBubble";
import type { PatchBlockFn } from "@/lib/chat/block-patch";
import type { ChatMessage } from "@/lib/chat/types";

/**
 * 距底部多少像素以内算"贴底"。
 *
 * 不能设成 0：滚动是整数像素 + 亚像素布局，差 1px 很常见；
 * 也不能太大：用户上滚一点点就还在跟随，会跟用户抢滚动条。
 * 96px ≈ 两行文字，刚好看完上一段还愿意被带着走。
 */
const STICK_THRESHOLD = 96;

/**
 * 对话流容器：只渲染"已有消息"。空状态由父组件（ChatPanel）决定是否展示。
 *
 *   - 居中宽度 max-w-3xl，左右留白，符合"对话优先"风格。
 *   - 自动滚动到底：新消息或流式 delta 触发。
 *
 * 为什么不用 `scrollIntoView({ behavior: "smooth" })` 一把梭：
 * 流式期间内容每帧都在长，smooth 滚动有惯性，每帧重新发起会互相打断——
 * 表现为页面抖动、有时干脆滚不动。所以只有"消息条数变了"（用户刚发一条）
 * 才用 smooth；流式增长用 auto（瞬时贴底），频率与渲染同频。
 */
export function MessageList({
  messages,
  isStreaming,
  onPatchBlock,
  scrollRef,
}: {
  messages: ChatMessage[];
  isStreaming: boolean;
  /** 就地编辑块：透传给气泡，气泡会把自己的 messageId 绑进去。 */
  onPatchBlock?: PatchBlockFn;
  /**
   * 滚动容器（ChatPanel 的 `<main>`）。不传时退化成 `bottomRef.scrollIntoView`，
   * 用于测试或被嵌在别的滚动容器里的场景。
   */
  scrollRef?: { current: HTMLElement | null };
}) {
  const bottomRef = useRef<HTMLDivElement>(null);

  /** 下一帧要不要跟。由用户自己的滚动行为决定，不由"内容变高"决定。 */
  const stick = useRef(true);
  /** 上一次的消息条数，用来区分"用户发了新消息"与"同一条消息在长个"。 */
  const prevCount = useRef(messages.length);

  /**
   * 用户在底部 → 跟随；用户往上翻 → 不打扰。
   *
   * 只在真正的 `scroll` 事件里更新这个状态，**不在内容变化时更新**：
   * 内容变高不会触发 scroll（scrollTop 没动），所以"正看着历史、回答又长了"
   * 不会把跟随状态误判成开启——反过来也说明，一次只涨几十像素的段落
   * 不会把用户"顶"出跟随区。
   */
  useEffect(() => {
    const el = scrollRef?.current;
    if (!el) return;

    const onScroll = () => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      stick.current = distance < STICK_THRESHOLD;
    };

    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scrollRef]);

  useEffect(() => {
    const appended = messages.length !== prevCount.current;
    prevCount.current = messages.length;

    // 用户刚发了一条（或首屏历史到位）：无论之前翻到哪，都回到底部。
    // 流式增长不走这里，它只尊重用户当前的滚动位置。
    if (appended) stick.current = true;
    if (!stick.current) return;

    const el = scrollRef?.current;
    const id = requestAnimationFrame(() => {
      if (el) {
        el.scrollTo({
          top: el.scrollHeight,
          behavior: appended ? "smooth" : "auto",
        });
      } else {
        bottomRef.current?.scrollIntoView({ block: "end" });
      }
    });
    return () => cancelAnimationFrame(id);
  }, [messages, isStreaming, scrollRef]);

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
