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
  /** 内容列：块内部的异步撑高（图表/图片）发生在它身上。 */
  const contentRef = useRef<HTMLDivElement>(null);

  /** 下一帧要不要跟。由用户自己的滚动行为决定，不由"内容变高"决定。 */
  const stick = useRef(true);
  /** 上一次的消息条数，用来区分"用户发了新消息"与"同一条消息在长个"。 */
  const prevCount = useRef(messages.length);
  /** 记住的上一次 scrollTop：降级判定的基准（见下）。 */
  const lastScrollTop = useRef(0);

  /**
   * 用户在底部 → 跟随；用户往上翻 → 不打扰。
   *
   * 判据的关键：**只有 scrollTop 变小才证明"用户想离开"**。
   *
   *   - 用户上滚（scrollTop 减小）→ 按 distance 判定，96px 内仍跟随（容忍
   *     亚像素与轻微上滚）；
   *   - 内容增长（scrollTop 不变、distance 变大）→ 不动状态：那正是"正在
   *     跟随"的表现，降级会自锁死——没有滚动就没有下一个 scroll 事件，
   *     误降级后没有任何机会恢复；
   *   - 视口伸缩（移动端地址栏收起/展开，clientHeight 变化让 distance 凭空
   *     变大）→ 同样不动状态：单一 distance 在数学上区分不了成因，而
   *     scrollTop 没动就说明不是用户在滚。
   *
   * 内容异步撑高（图表/图片）连 scroll 事件都不会发，由下面的
   * ResizeObserver 补贴底。
   */
  useEffect(() => {
    const el = scrollRef?.current;
    if (!el) return;

    const onScroll = () => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      const goingUp = el.scrollTop < lastScrollTop.current - 1;
      lastScrollTop.current = el.scrollTop;
      if (goingUp) {
        stick.current = distance < STICK_THRESHOLD;
      } else if (distance < STICK_THRESHOLD) {
        stick.current = true;
      }
      // 其余情况（scrollTop 未变小、distance 仍大）：内容在长或视口在缩，
      // 保持现状——重新贴底由 ResizeObserver 负责。
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scrollRef]);

  /**
   * 两个"不经过 React state、也不触发 scroll 事件"的高度变化，都由
   * ResizeObserver 补上：
   *
   *   1. **内容异步撑高**：图表容器量出宽度后才把 SVG 撑到真实高度、
   *      图片加载完成那一刻——这些变化不碰任何 state，scroll 事件也
   *      不会发（scrollTop 没动），上面的跟随 effect 感知不到。表现为
   *      图表成型的一瞬视口底"浮"在内容中间。观察内容列，still stick
   *      就补一次贴底。
   *   2. **视口伸缩**：地址栏收起/展开让 clientHeight 变化，若正在跟随
   *      则视口底会露出一截——立即重贴底；不在跟随则什么都不做。
   *
   * scrollTo 不改变任何被观察元素的高度，回调不会自激循环；它触发的
   * scroll 事件里 scrollTop 只增不减，也不会把 stick 误降级。
   */
  useEffect(() => {
    const el = scrollRef?.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    const ro = new ResizeObserver(() => {
      if (!stick.current) return;
      el.scrollTo({ top: el.scrollHeight, behavior: "auto" });
    });
    if (contentRef.current) ro.observe(contentRef.current);
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollRef, messages.length > 0]);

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
    <div ref={contentRef} className="mx-auto flex w-full max-w-3xl flex-col gap-6 py-6">
      {messages.map((m) => (
        <MessageBubble key={m.id} message={m} onPatchBlock={onPatchBlock} />
      ))}
      <div ref={bottomRef} />
    </div>
  );
}
