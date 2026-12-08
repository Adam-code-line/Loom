"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MessageBubble } from "./MessageBubble";
import type { PatchBlockFn } from "@/lib/chat/block-patch";
import type { ChatMessage, ChatStreamStatus } from "@/lib/chat/types";

/**
 * 距底部多少像素以内算"贴底"。
 *
 * 不能设成 0：滚动是整数像素 + 亚像素布局，差 1px 很常见；
 * 也不能太大：用户上滚一点点就还在跟随，会跟用户抢滚动条。
 * 96px ≈ 两行文字，刚好看完上一段还愿意被带着走。
 */
const STICK_THRESHOLD = 96;

/**
 * 渲染窗口：初始只挂载最近 50 条，滚近顶部再往前扩 50 条（见下）。
 *
 * 这是文档（流式渲染机制与优化.md §8.4）虚拟滚动演进列表的**第一级**：
 * "最近 N 条 + 顶部加载更早"。消息数据本来就全在内存里（Query 缓存），
 * 所以"加载更早"没有网络请求、是同步的——它裁的不是数据，是 **DOM**：
 * 几百条消息的会话里，样式计算和内存不再随历史总量增长。
 * 第二级（content-visibility）、第三级（真虚拟化）暂不做。
 */
const INITIAL_VISIBLE = 50;
const LOAD_MORE_BATCH = 50;
/** 滚动容器顶部向上多少像素内算"接近顶部"，提前于撞顶触发加载。 */
const LOAD_MORE_MARGIN = "240px 0px";

/**
 * 对话流容器：只渲染"已有消息"。空状态由父组件（ChatPanel）决定是否展示。
 *
 *   - 居中宽度 max-w-3xl，左右留白，符合"对话优先"风格。
 *   - 自动滚动到底：新消息或流式 delta 触发。
 *   - 历史很长时只挂载最近 50 条，滚近顶部自动往前扩（IntersectionObserver）。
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
  streamStatus,
  jumpRequest,
}: {
  messages: ChatMessage[];
  isStreaming: boolean;
  /** 就地编辑块：透传给气泡，气泡会把自己的 messageId 绑进去。 */
  onPatchBlock?: PatchBlockFn;
  /**
   * 服务端状态帧（P2 上下文注入的"正在检索"提示）。只对**还在流式中的
   * 那条** assistant 消息生效——历史消息拿到的恒是 undefined（引用稳定，
   * memo 链不受影响）。
   */
  streamStatus?: ChatStreamStatus | null;
  /**
   * 滚动容器（ChatPanel 的 `<main>`）。不传时退化成 `bottomRef.scrollIntoView`，
   * 用于测试或被嵌在别的滚动容器里的场景。
   */
  scrollRef?: { current: HTMLElement | null };
  /**
   * 阶段点跳转请求（ChatPanel 的对话阶段点）。`messages` 每帧都在变，
   * 不能按引用触发，所以用 `nonce` 区分"新的一次跳转"。
   */
  jumpRequest?: { id: string; nonce: number } | null;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  /** 内容列：块内部的异步撑高（图表/图片）发生在它身上。 */
  const contentRef = useRef<HTMLDivElement>(null);
  /** 顶部哨兵：滚近它就往前扩渲染窗口。 */
  const topSentinelRef = useRef<HTMLDivElement>(null);

  /** 下一帧要不要跟。由用户自己的滚动行为决定，不由"内容变高"决定。 */
  const stick = useRef(true);
  /** 上一次的消息条数，用来区分"用户发了新消息"与"同一条消息在长个"。 */
  const prevCount = useRef(messages.length);
  /** 记住的上一次 scrollTop：降级判定的基准（见下）。 */
  const lastScrollTop = useRef(0);

  // ---- 渲染窗口（最近 N 条 + 顶部加载更早） ----

  /** 当前挂载多少条。初始只挂最近 50 条，滚近顶部往前扩。 */
  const [renderCount, setRenderCount] = useState(INITIAL_VISIBLE);
  /**
   * 锚定记录：触发"加载更早"那一瞬的 scrollTop / scrollHeight。
   *
   * 往顶部插入内容会把用户当前视口**往下推**——顶部多出 5000px，原来看的
   * 内容就被顶出视口。修正是纯算术的：插入后 scrollTop 加上"新增的高度"
   * （= 新 scrollHeight − 旧 scrollHeight），视觉位置就一动不动。
   * 记录和修正都发生在同一帧内（layout effect），用户不可能插进滚动。
   */
  const anchor = useRef<{ top: number; height: number } | null>(null);

  /** 未挂载的更早消息数；为 0 时不渲染哨兵、不建观察器。 */
  const hiddenCount = Math.max(0, messages.length - renderCount);
  /** 实际渲染的切片。数组本身没变，所以 memo 链（MessageBubble）不受影响。 */
  const visibleMessages = useMemo(
    () => (hiddenCount > 0 ? messages.slice(-renderCount) : messages),
    [messages, renderCount, hiddenCount],
  );
  /** observer 回调里要读最新总长：走 ref，避免把它放进依赖导致流式期间频繁重建。 */
  const totalRef = useRef(messages.length);
  totalRef.current = messages.length;

  /**
   * 滚近顶部 → 往前扩一批。
   *
   * 用 IntersectionObserver 而不是 scroll 监听：它只在"哨兵进入/离开"时
   * 触发一次，不用每帧算距离。哨兵追加后仍在原位吗？不——扩窗后哨兵上方
   * 多出整整一批内容，它被推离触发区，用户继续上滚才会再次相交，
   * 天然形成"滚多少补多少"的无限滚动，不会一次性全量展开。
   *
   * 依赖是布尔而不是 hiddenCount 的数值：流式期间消息总数每帧 +1 会推着
   * hiddenCount 变，没必要为此反复 disconnect / observe。
   */
  useEffect(() => {
    const el = scrollRef?.current;
    const sentinel = topSentinelRef.current;
    if (!el || !sentinel || hiddenCount === 0) return;
    if (typeof IntersectionObserver === "undefined") return;

    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        // 记录锚点：这一帧的滚动坐标。修正发生在下面的 layout effect。
        anchor.current = { top: el.scrollTop, height: el.scrollHeight };
        setRenderCount((c) => Math.min(c + LOAD_MORE_BATCH, totalRef.current));
      },
      { root: el, rootMargin: LOAD_MORE_MARGIN },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [scrollRef, hiddenCount > 0]);

  /** 锚定修正：扩窗后的 DOM 已更新，把滚动位置补回视觉原位。 */
  useLayoutEffect(() => {
    if (!anchor.current) return;
    const el = scrollRef?.current;
    if (el) {
      const delta = el.scrollHeight - anchor.current.height;
      el.scrollTop = anchor.current.top + delta;
    }
    anchor.current = null;
  }, [renderCount, scrollRef]);

  /**
   * 阶段点跳转：滚到目标那一轮。
   *
   * 目标可能还没挂载（渲染窗口只留最近 50 条）——先把窗口扩到目标再留一点
   * 上文，等 `renderCount` 生效后本 effect 会再跑一次，这时才真正滚动。
   * `nonce` 是"一次新跳转"的凭据：`messages` 流式期间每帧都变，
   * 按引用判断会把同一次跳转重复执行。
   */
  const lastJumpNonce = useRef(0);
  useLayoutEffect(() => {
    if (!jumpRequest || jumpRequest.nonce === lastJumpNonce.current) return;
    // 跳转是"我想看这里"：扩窗 / 滚动的整个过程中都不要被流式内容拽回底部。
    stick.current = false;

    const index = messages.findIndex((m) => m.id === jumpRequest.id);
    if (index < 0) {
      lastJumpNonce.current = jumpRequest.nonce;
      return;
    }
    const needed = messages.length - index + 4;
    if (needed > renderCount) {
      setRenderCount(Math.min(messages.length, needed));
      return;
    }

    lastJumpNonce.current = jumpRequest.nonce;
    const el = scrollRef?.current;
    const target = contentRef.current?.querySelector<HTMLElement>(
      `[data-chat-turn="${jumpRequest.id}"]`,
    );
    if (!el || !target) return;

    const top =
      target.getBoundingClientRect().top -
      el.getBoundingClientRect().top +
      el.scrollTop -
      12;
    el.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }, [jumpRequest, messages, renderCount, scrollRef]);

  /**
   * 用户在底部 → 跟随；用户往上滚 → 不打扰。
   *
   * 判据的关键：**scrollTop 变小就是"用户想离开"，立即脱离**。
   *
   *   - 用户上滚（scrollTop 减小）→ 直接脱离。旧版这里还要求 distance
   *     ≥ 96px，与贴底 rAF 组合会把触控板的小步幅滚动永远困在阈值内：
   *     每个分片刚把 distance 推高几像素，下一帧就被拉回底部，累计永远
   *     到不了 96——表现为流式时"向上滚动难脱离"（块成型撑高后尤其明显，
   *     用户自然的小幅上滚全被吞掉）。goingUp 本身已排除程序来源——
   *     贴底 scrollTo 只会让 scrollTop 增大，不需要 distance 复核；
   *   - 内容增长（scrollTop 不变、distance 变大）→ 不动状态：那正是"正在
   *     跟随"的表现，降级会自锁死——没有滚动就没有下一个 scroll 事件，
   *     误降级后没有任何机会恢复；
   *   - 视口伸缩（移动端地址栏收起/展开，clientHeight 变化让 distance 凭空
   *     变大）→ 同样不动状态：单一 distance 在数学上区分不了成因，而
   *     scrollTop 没动就说明不是用户在滚。
   *
   * 恢复路径保持不变：下滚回到距底 96px 内自动恢复跟随。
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
        // 任何真实的用户上滚都立即脱离——不等 distance 爬过阈值（原因见上）。
        stick.current = false;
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

  // 每条 assistant 回答对应的用户输入（紧邻它的前一条 user 消息原文）：
  // 整段追问面板的引用说明用。一次遍历建表，渲染时 O(1) 查。
  // （必须在 early return 之前——hooks 不能条件化。）
  const askedWith = useMemo(() => {
    const map = new Map<string, string>();
    let last = "";
    for (const msg of messages) {
      if (msg.role === "user") last = msg.content;
      else if (msg.role === "assistant") map.set(msg.id, last);
    }
    return map;
  }, [messages]);

  if (messages.length === 0) return null;

  return (
    <div
      ref={contentRef}
      className="mx-auto flex w-full max-w-3xl flex-col gap-6 py-6 [overflow-anchor:none]"
    >
      {/* 渲染窗口哨兵：放在最前。滚近顶部（上方 240px）触发往前扩一批；
          扩窗后它被新内容推离触发区，继续上滚才会再次相交。 */}
      {hiddenCount > 0 && <div ref={topSentinelRef} aria-hidden className="h-px" />}
      {visibleMessages.map((m) => (
        <MessageBubble
          key={m.id}
          message={m}
          userQuestion={askedWith.get(m.id)}
          onPatchBlock={onPatchBlock}
          streamStatus={m.done === false ? streamStatus : undefined}
        />
      ))}
      <div ref={bottomRef} />
    </div>
  );
}
