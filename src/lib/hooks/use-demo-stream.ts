"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { nid } from "@/lib/utils";
import { createDeltaBuffer, type DeltaBuffer } from "@/lib/chat/delta-buffer";
import { scheduleFrame } from "./use-chat-stream";
import type { ChatMessage, ChatUsage } from "@/lib/chat/types";

/**
 * 本地模拟流式 Hook（landing 现场演示专用）。
 *
 * 为什么不直接用 `useChatStream`：那条路要请求 `/api/chat`，而 demo Provider
 * 只在"一个真实 Key 都没配"时注册——配好 Key 的环境里 landing 的演示会
 * 整体失效。landing 的演示必须是**永远可用的**，所以改为在浏览器里本地
 * 播放预置剧本。
 *
 * 与真实链路的对齐是刻意的，逐项对应：
 *   - 剧本（`landingDemoScript()`）与 demo Provider 播的是同一份文本，
 *     围栏形状与 `/api/chat` 吐出的一致（表格围栏直接用 `serializeBlockFence`
 *     生成，就是服务端那条路径的同一个函数）；
 *   - 分块节奏照搬 demo Provider 的 `streamText`：3–8 字符不均匀步长 +
 *     12ms 间隔，肉眼与真实 token 流无法区分；
 *   - 合帧用同一个 `createDeltaBuffer` + 同一个 `scheduleFrame`——下游
 *     （parseBlocks → 块调度 → 渲染）拿到的输入与真实对话完全一致。
 *
 * 因此这不是"放视频"，是**同一条渲染链路、不同的数据源**：landing 演示里
 * 骨架屏变图表、块逐个成型，每一个环节都是真的在跑。
 */

/** 3–8 字符的摆动步长 + 12ms 节拍（与 demo Provider 完全一致）。 */
const STEP_MIN = 3;
const STEP_SPAN = 6;
const TICK_MS = 12;

/** 可被 AbortSignal 打断的 sleep：中断即刻返回，不用等满一个 tick。 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export function useDemoStream(script: string) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const bufferRef = useRef<DeltaBuffer | null>(null);

  useEffect(() => {
    return () => {
      bufferRef.current?.flush();
      bufferRef.current = null;
    };
  }, []);

  const sendMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || isStreaming) return;

      const userMsg: ChatMessage = {
        id: nid("msg"),
        role: "user",
        content: trimmed,
        createdAt: Date.now(),
      };
      const assistantMsg: ChatMessage = {
        id: nid("msg"),
        role: "assistant",
        content: "",
        createdAt: Date.now(),
        done: false,
      };
      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      setIsStreaming(true);

      // 与 use-chat-stream 相同的合帧策略：delta 进缓冲，每帧最多提交一次。
      const buffer = createDeltaBuffer((chunk) => {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsg.id ? { ...m, content: m.content + chunk } : m,
          ),
        );
      }, scheduleFrame);
      bufferRef.current = buffer;

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        let index = 0;
        while (index < script.length) {
          if (controller.signal.aborted) break;
          const step = STEP_MIN + (index % STEP_SPAN);
          buffer.push(script.slice(index, index + step));
          index += step;
          await sleep(TICK_MS, controller.signal);
        }

        buffer.flush();
        // 用量照 demo Provider 的估算口径（中文约 2 字符 / token），徽章有数可显。
        const usage: ChatUsage = {
          inputTokens: Math.max(1, Math.round(trimmed.length / 2)),
          outputTokens: Math.max(1, Math.round(script.length / 2)),
        };
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsg.id
              ? { ...m, done: true, aborted: controller.signal.aborted, usage }
              : m,
          ),
        );
      } finally {
        buffer.flush();
        setIsStreaming(false);
        abortRef.current = null;
        bufferRef.current = null;
      }
    },
    [script, isStreaming],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
  }, []);

  return { messages, sendMessage, stop, reset, isStreaming };
}
