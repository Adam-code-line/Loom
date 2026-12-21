"use client";

import { memo, useState } from "react";

/** 一个对话阶段：一条用户提问 + 紧随其后的 AI 回答，对应一个可跳转节点。 */
export type ChatTurn = {
  /** 用户消息 id（与消息流里的 `data-chat-turn` 对应）。 */
  id: string;
  /** 提问原文（已 trim），悬停预览用。 */
  text: string;
  /** 该轮 AI 回答原文（已 trim），悬停预览截取片段展示。 */
  answer?: string;
  /** 轮次，从 1 开始。 */
  round: number;
};

/**
 * 轨道最多显示多少段。
 *
 * 横条是"阶段"不是"目录"：超过这个量级后按均匀间隔取样，轨道高度可控，
 * 悬停预览也不会在屏幕外。取样保留首尾两轮，中间按等距取。
 */
const MAX_STAGES = 24;

/** 悬停卡里 AI 回答片段的最大字符数：只给一段，不把整篇回答塞进去。 */
const MAX_ANSWER_CHARS = 220;

/**
 * 把 AI 回答压成一段可读的纯文本片段：
 * 去掉代码围栏标记 / 图片 / 链接地址 / 常见 Markdown 标记，折叠空白。
 */
function answerSnippet(raw: string): string {
  const plain = raw
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_~|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > MAX_ANSWER_CHARS
    ? `${plain.slice(0, MAX_ANSWER_CHARS)}…`
    : plain;
}

function sampleStages(turns: ChatTurn[]): ChatTurn[] {
  if (turns.length <= MAX_STAGES) return turns;
  const picked = new Map<number, ChatTurn>();
  for (let i = 0; i < MAX_STAGES; i += 1) {
    const at = Math.round((i * (turns.length - 1)) / (MAX_STAGES - 1));
    picked.set(at, turns[at]);
  }
  return [...picked.values()];
}

/**
 * 对话阶段轨道（Qoder 式）：长对话时在聊天区左缘列一列横条，
 * 一条横条 = 一轮问答；悬停时横条变长并浮出预览卡（提问 + AI 回答片段），
 * 点击滚到那一轮。
 *
 * 轨道吸附在聊天区左缘（`left-1.5`，相对外层 `relative` 容器），
 * 不随正文列宽度漂移。窄屏 / 留白不够时由外层不渲染（会压正文）。
 */
/** 横条最短 / 最长宽度（px）：离焦点越远越短，焦点处最长。 */
const BAR_MIN_W = 10;
const BAR_MAX_W = 24;
/** 距焦点 0/1/2/3 格的递进系数，再远就回到最短。 */
const BAR_FALLOFF = [1, 0.6, 0.34, 0.17];
/** 没有悬停时，当前轮作为焦点的强度（比悬停略弱）。 */
const ACTIVE_STRENGTH = 0.78;

/**
 * 按与焦点横条的距离算递进强度（0–1）：
 * 焦点处最长最深，上下相邻横条逐级变短变淡。
 */
function barLevel(index: number, focusIndex: number, strength: number): number {
  if (focusIndex < 0) return 0;
  const distance = Math.abs(index - focusIndex);
  const falloff = BAR_FALLOFF[distance] ?? 0;
  return falloff * strength;
}

export const ChatTurnRail = memo(function ChatTurnRail({
  turns,
  activeId,
  onJump,
}: {
  turns: ChatTurn[];
  /** 当前视口所在的那一轮（由 ChatPanel 按滚动位置算）。 */
  activeId: string | null;
  onJump: (id: string) => void;
}) {
  const stages = sampleStages(turns);
  /** 当前悬停 / 聚焦的横条下标；离开后回落到当前轮。 */
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const activeIndex = stages.findIndex((t) => t.id === activeId);
  const focusIndex = hoverIndex ?? activeIndex;
  const strength = hoverIndex !== null ? 1 : ACTIVE_STRENGTH;

  return (
    <nav
      aria-label="对话阶段"
      className="pointer-events-auto absolute left-1.5 top-1/2 hidden -translate-y-1/2 flex-col items-start gap-0.5 xl:flex"
    >
      {stages.map((turn, index) => {
        const active = turn.id === activeId;
        const snippet = turn.answer ? answerSnippet(turn.answer) : "";
        const level = barLevel(index, focusIndex, strength);
        const width = Math.round(BAR_MIN_W + (BAR_MAX_W - BAR_MIN_W) * level);
        // 横条底色用 foreground token，深浅由透明度控制：越靠近焦点越实。
        const opacity = 0.18 + 0.52 * level;
        return (
          <button
            key={turn.id}
            type="button"
            onClick={() => onJump(turn.id)}
            onMouseEnter={() => setHoverIndex(index)}
            onMouseLeave={() => setHoverIndex((prev) => (prev === index ? null : prev))}
            onFocus={() => setHoverIndex(index)}
            onBlur={() => setHoverIndex((prev) => (prev === index ? null : prev))}
            aria-current={active ? "location" : undefined}
            aria-label={`跳到第 ${turn.round} 轮${turn.text ? `：${turn.text.slice(0, 40)}` : ""}`}
            className="group/dot relative flex h-2.5 w-7 items-center"
          >
            {/* 横条：焦点处最长最深，邻近横条按距离递进变化（宽度 / 透明度过渡）。 */}
            <span
              aria-hidden
              className="block h-0.5 origin-left rounded-full bg-foreground transition-[width,opacity] duration-200 ease-out motion-reduce:transition-none"
              style={{ width, opacity }}
            />
            {/* 悬停预览：本轮提问（最多 2 行）+ AI 回答片段（最多 6 行），浮在横条右侧。 */}
            <span className="pointer-events-none absolute left-full top-1/2 z-10 ml-1.5 hidden w-72 -translate-y-1/2 rounded-lg border border-foreground/10 bg-card px-3 py-2.5 text-left shadow-panel group-hover/dot:block group-focus-visible/dot:block">
              <span className="block text-3xs text-muted-foreground">
                第 {turn.round} 轮
              </span>
              <span className="mt-0.5 line-clamp-2 block text-xs font-medium leading-relaxed text-foreground">
                {turn.text || "（空消息）"}
              </span>
              {snippet && (
                <span className="mt-1.5 line-clamp-6 block border-t border-foreground/10 pt-1.5 text-2xs leading-relaxed text-muted-foreground">
                  {snippet}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </nav>
  );
});
