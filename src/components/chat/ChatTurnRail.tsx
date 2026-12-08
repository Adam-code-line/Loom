"use client";

import { memo } from "react";

import { cn } from "@/lib/utils";

/** 一个对话阶段：一条用户提问对应的可跳转节点。 */
export type ChatTurn = {
  /** 用户消息 id（与消息流里的 `data-chat-turn` 对应）。 */
  id: string;
  /** 提问原文（已 trim），悬停预览用。 */
  text: string;
  /** 轮次，从 1 开始。 */
  round: number;
};

/**
 * 轨道最多显示多少段。
 *
 * 圆点是"阶段"不是"目录"：超过这个量级后按均匀间隔取样，轨道高度可控，
 * 悬停预览也不会在屏幕外。取样保留首尾两轮，中间按等距取。
 */
const MAX_STAGES = 24;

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
 * 对话阶段点（Trae 式）：长对话时在最左侧（历史侧栏右边）列一列圆点，
 * 一个点 = 一轮提问；悬停预览问题，点击滚到那一轮。
 *
 * 轨道吸附在聊天区左缘（`left-1.5`，相对外层 `relative` 容器），
 * 不随正文列宽度漂移。窄屏 / 留白不够时由外层不渲染（会压正文）。
 */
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

  return (
    <nav
      aria-label="对话阶段"
      className="pointer-events-auto absolute left-1.5 top-1/2 hidden -translate-y-1/2 flex-col items-center gap-0.5 xl:flex"
    >
      {stages.map((turn) => {
        const active = turn.id === activeId;
        return (
          <button
            key={turn.id}
            type="button"
            onClick={() => onJump(turn.id)}
            aria-current={active ? "location" : undefined}
            aria-label={`跳到第 ${turn.round} 轮${turn.text ? `：${turn.text.slice(0, 40)}` : ""}`}
            className="group/dot relative flex size-4 items-center justify-center"
          >
            <span
              className={cn(
                "block rounded-full transition",
                active
                  ? "size-2 bg-foreground/70"
                  : "size-1.5 bg-foreground/20 group-hover/dot:bg-foreground/45",
              )}
            />
            {/* 悬停预览：问题原文（最多 3 行），浮在圆点右侧。 */}
            <span className="pointer-events-none absolute left-full top-1/2 z-10 ml-1.5 hidden w-60 -translate-y-1/2 rounded-lg border border-foreground/10 bg-card px-2.5 py-2 text-left shadow-panel group-hover/dot:block">
              <span className="block text-3xs text-muted-foreground">
                第 {turn.round} 轮
              </span>
              <span className="mt-0.5 line-clamp-3 block text-xs leading-relaxed text-foreground">
                {turn.text || "（空消息）"}
              </span>
            </span>
          </button>
        );
      })}
    </nav>
  );
});
