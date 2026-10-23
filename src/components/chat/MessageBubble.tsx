"use client";

import { memo, useMemo } from "react";
import { User2 } from "lucide-react";
import { Markdown } from "@/lib/chat/markdown";
import { parseBlocks } from "@/lib/chat/blocks-parser";
import { BlockScheduler } from "@/components/render/BlockScheduler";
import { ThinkingIndicator } from "./ThinkingIndicator";
import { BlockActions, MessageToArtifactButton } from "./BlockActions";
import type { ChatMessage } from "@/lib/chat/types";

/**
 * 单条消息气泡。
 *
 *   - user：右对齐、灰底圆角；不渲染 markdown，原文保留换行。
 *   - assistant：左对齐、白底 + 细左边框；
 *       - 解析 message.content 为 blocks。
 *       - 若只有 1 个 markdown 块（典型场景：常规对话文本），走 Markdown 渲染以保留
 *         react-markdown + remark-gfm 的完整语法覆盖。
 *       - 否则（出现 chart / canvas / component / artifact 任一）走 BlockScheduler。
 *   - 流式生成期间显示"打字光标"（一条细线）。
 *   - 中止时给一个淡"已停止"标记（依然用次要色，不上主题色）。
 *   - 主题克制：标题、徽标默认中性灰黑，仅"主品牌色"留给 Logo / 主 CTA。
 *
 * 包 memo 的意义：流式期间每个 delta 都会让 MessageList 重渲染，
 * 而历史消息的对象引用并未改变（use-chat-stream 用 `prev.map(m => 命中才替换)`），
 * 所以 memo 能让几十条历史气泡全部跳过——只有正在流式输出的那条会重渲染。
 */
export const MessageBubble = memo(function MessageBubble({
  message,
}: {
  message: ChatMessage;
}) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="flex max-w-[85%] items-start gap-2">
          <div className="rounded-2xl rounded-br-md border border-foreground/[0.06] bg-secondary px-4 py-2.5 text-sm leading-relaxed text-foreground shadow-panel">
            <p className="whitespace-pre-wrap">{message.content}</p>
          </div>
          <span className="mt-1 inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06] text-foreground/60">
            <User2 className="size-3.5" />
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex justify-start">
      <div className="max-w-[85%]">
        <AssistantBody message={message} />
        {(message.usage || message.aborted) && (
          <div className="mt-1.5 flex items-center gap-2 px-1 text-xs text-muted-foreground">
            {message.aborted && <span>已停止</span>}
            {message.usage && (
              <span className="font-mono">
                in {message.usage.inputTokens.toLocaleString()} · out{" "}
                {message.usage.outputTokens.toLocaleString()}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

/**
 * 助手消息主体：根据 blocks 形态选择 Markdown 直渲或 BlockScheduler。
 */
function AssistantBody({ message }: { message: ChatMessage }) {
  // pending 只在流式期间开：没写完的围栏标记成"生成中"占位，避免裸代码刷屏。
  // 一旦 done（本轮结束或历史消息），解析器回到原语义——
  // 那时若围栏仍未闭合，说明模型输出有问题，宁可把原文显示出来让人排查，
  // 也不要用一个永远转圈的骨架屏把内容吞掉。
  const streaming = message.done === false;
  const blocks = useMemo(
    () => parseBlocks(message.content, { pending: streaming }),
    [message.content, streaming],
  );

  // 简化路径：只有 1 个 markdown 块时，沿用 Markdown 组件以享受 react-markdown + remark-gfm 的语法覆盖。
  const singleMarkdown =
    blocks.length === 1 && blocks[0].kind === "markdown";

  // 还没收到第一个字。此时 content 为空 → parseBlocks 返回 [] →
  // singleMarkdown 不成立、也没有任何块可渲染，气泡会是一张空卡片。
  // 首 token 可能要等十几秒（旗舰 / 思考模型），必须单独给等待反馈，
  // 否则用户以为请求没发出去。
  const waiting = !message.done && !message.content;

  return (
    <div className="rounded-2xl rounded-bl-md border border-foreground/10 bg-card px-4 py-3 text-sm text-foreground shadow-panel">
      {waiting ? (
        <ThinkingIndicator />
      ) : singleMarkdown ? (
        <>
          {/* 单块也要挂操作条：一段话同样是可复用的积木，能单独存成工件。 */}
          <div className="group/block relative">
            <Markdown source={message.content} />
            <BlockActions block={blocks[0]} />
          </div>
          {!message.done && (
            <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse bg-foreground/40 align-middle" />
          )}
          <MessageToArtifactButton blocks={blocks} />
        </>
      ) : (
        <div className="space-y-2">
          {blocks.map((b) => (
            // 每个块各包一层 group/block：悬停时只显示"这一块"的操作条，
            // 不会整条消息一起亮起来。
            <div key={b.id} className="group/block relative">
              <BlockScheduler block={b} />
              <BlockActions block={b} />
            </div>
          ))}
          {!message.done && (
            <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse bg-foreground/40 align-middle" />
          )}
          <MessageToArtifactButton blocks={blocks} />
        </div>
      )}
    </div>
  );
}