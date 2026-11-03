"use client";

import { Markdown } from "@/lib/chat/markdown";
import { useBlockContext } from "@/components/render/block-context";

/**
 * Markdown 块渲染器：取当前块的生成状态，交给 Markdown 组件。
 *
 * 为什么要读 context 而不是加 prop：`BlockScheduler` 是 memo 的，多一个 prop
 * 会让**所有**定型块在流式开始/结束时各重渲染一次；context 只有真正消费它的
 * 这一层（每条消息末尾那个正在长的 markdown 块）会被通知。
 *
 * 文档页 / 预览 / 分享页没有 Provider，读到 INERT（streaming: false），
 * 走完整渲染——那些场景本来就是定稿内容。
 */
export function MarkdownBlock({ source }: { source: string }) {
  const { streaming } = useBlockContext();
  return <Markdown source={source} streaming={streaming} />;
}
