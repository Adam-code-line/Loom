"use client";

import { useEffect, useMemo, useRef } from "react";

import type { ChatMessage, ChatStreamStatus } from "@/lib/chat/types";

import { mascotSend } from "./store";

/**
 * 把聊天流映射成鲁姆的事件（方案 §3.1 的事件源一列）。
 *
 * 刻意只依赖 `useChatStream` 已经暴露的四个信号，不改 Hook、不加链路：
 *   isStreaming 上升沿   → CHAT_START      （想）
 *   status 帧            → STATUS_FRAME    （还在想：检索文档 / 工具执行）
 *   助手文本变长         → STREAM_PROGRESS （开工织）
 *   isStreaming 下降沿   → STREAM_DONE / STREAM_ERROR
 *
 * 阶段三 E（智库可感知方案）加两个分支：整理卡的执行期 / 完成帧映射成
 * WIKI_INGEST_START / WIKI_INGEST_DONE——鲁姆"参与劳动"，落库成功庆祝。
 *
 * 去抖按方案 §3.2："weaving 的针脚感按**块定型**节拍，不按 token"——
 * P0 用内容长度变化触发，长度不变的状态帧不会让状态机空转；高频 delta
 * 由 React 批处理 + 状态机的"同状态不 set"吃掉了。
 */
export function useMascotChatBinding(stream: {
  isStreaming: boolean;
  error: string | null;
  messages: ChatMessage[];
  streamStatus: ChatStreamStatus | null;
}): void {
  const wasStreaming = useRef(false);
  const prevLen = useRef(0);

  const assistantLen = useMemo(() => {
    for (let i = stream.messages.length - 1; i >= 0; i -= 1) {
      if (stream.messages[i].role === "assistant") {
        return stream.messages[i].content.length;
      }
    }
    return 0;
  }, [stream.messages]);

  // 一轮的起止：只认上升沿/下降沿，error 变化不重复触发。
  useEffect(() => {
    if (stream.isStreaming && !wasStreaming.current) {
      prevLen.current = 0;
      mascotSend("CHAT_START");
    } else if (!stream.isStreaming && wasStreaming.current) {
      mascotSend(stream.error ? "STREAM_ERROR" : "STREAM_DONE");
    }
    wasStreaming.current = stream.isStreaming;
  }, [stream.isStreaming, stream.error]);

  // 正文开始吐字 → 从"想"切到"织"。
  useEffect(() => {
    if (!stream.isStreaming) return;
    if (assistantLen > prevLen.current) {
      prevLen.current = assistantLen;
      mascotSend("STREAM_PROGRESS");
    }
  }, [assistantLen, stream.isStreaming]);

  // 服务端状态帧：检索 → 维持"想"；整理 → 专门的劳动/庆祝事件（阶段三 E）。
  useEffect(() => {
    if (!stream.isStreaming || !stream.streamStatus) return;
    const stage = stream.streamStatus.stage;
    if (stage === "wiki_upsert") {
      mascotSend("WIKI_INGEST_START");
    } else if (stage === "wiki_upsert_done") {
      mascotSend("WIKI_INGEST_DONE");
    } else {
      mascotSend("STATUS_FRAME");
    }
  }, [stream.isStreaming, stream.streamStatus]);
}
