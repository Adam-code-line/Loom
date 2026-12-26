"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { nid } from "@/lib/utils";
import { createDeltaBuffer, type DeltaBuffer } from "@/lib/chat/delta-buffer";
import type { MessageImage } from "@/lib/extensions/types";
import {
  DEFAULT_DOC_ONLY_PROMPT,
  normalizeDocRefs,
  type ChatDocRef,
} from "@/lib/chat/doc-refs";
import type { ChatMessage, ChatStreamStatus, ChatUsage } from "@/lib/chat/types";
import { taskRefFromStatus } from "@/lib/chat/agent-task";
import { finalizeAssistantMessage } from "@/lib/chat/stream-finalize";

/**
 * 把一个提交安排到下一个动画帧。
 *
 * 用 `requestAnimationFrame` 而不是 `setTimeout`：它和浏览器的绘制节奏对齐，
 * 一帧内到达多个 delta 只提交一次，且不会在标签页隐藏时继续空转
 * （隐藏页 rAF 会暂停——文本攒在缓冲里，`done` / `abort` 时强制 flush，不丢字）。
 *
 * 判断"有没有帧调度器"要看 `requestAnimationFrame` 本身，而不是 `window`：
 * jsdom 默认有 window 却没有 rAF（要开 `pretendToBeVisual`），按 window 判会漏，
 * 下一行照样 `ReferenceError`。没有就降级成 16ms 定时器（约 60fps 的等价节奏）。
 *
 * 导出供 use-demo-stream 复用：landing 的本地模拟流必须与真实链路保持
 * 同一套提交节奏，两个消费者看到的动画才一致。
 */
export function scheduleFrame(run: () => void): () => void {
  if (typeof requestAnimationFrame !== "function") {
    const timer = setTimeout(run, 16);
    return () => clearTimeout(timer);
  }
  const frame = requestAnimationFrame(run);
  return () => cancelAnimationFrame(frame);
}

/**
 * 流式聊天 Hook。
 *
 *   - 客户端 fetch /api/chat，按 NDJSON 行解析 `{ delta, done, usage, error }`。
 *   - 助手消息在生成过程中以"空消息 + delta 追加"形式存在；渲染层可据此显示光标。
 *   - 用 AbortController 支持"停止生成"：取消后会保留已吐出文本，并把该条标记为 aborted。
 *   - 总用量在每次收尾帧累加，对应顶栏模型切换器面板里的累计输入/输出 token。
 *
 * 返回值稳定：sendMessage / stop / reset 都用 useCallback 缓存，messages 用不可变更新。
 */
export function useChatStream(options: {
  providerId: string;
  model: string;
  /**
   * 会话 id（**可观测性用**，不影响对话内容）。
   *
   * 服务端拿到它之后，这一轮所有事件都会带上 `ctx.conversationId`，
   * 于是 `grep '"conversationId":"xxx"'` 能捞出**整段对话**发生了什么，
   * 而不只是某一轮（turnId 只能串单轮）。
   *
   * /c/new 的第一轮是 null —— 那时会话还没建（见 useConversationSync 的
   * "用到才建"），那一轮只能靠 turnId + 时间相邻来关联。
   */
  conversationId?: string | null;
  /**
   * 可选的系统提示词。对话页用它按本轮输入裁剪区块清单，
   * 让模型知道这次该教哪些块，而不是在闲聊。
   * 放在 options 里而不是 UI 层拼接，是为了避免它被当成用户消息显示。
   *
   * 也接受函数：此时按**本轮用户输入**现算，用于"按需求裁剪区块清单"（任务 5a）。
   * 每轮都重算是有意的——第一轮问"写段文案"、第五轮问"顺便做个落地页"，
   * 需要的区块清单不同，用首轮那一份就会缺 hero / cta。
   */
  systemPrompt?: string | ((userText: string) => string);
  /**
   * 首屏由服务端恢复的历史消息。
   *
   * 用惰性初始值而不是"effect 里 setMessages"：后者会先渲染一帧空对话、
   * 再把历史灌进来，视觉上是明显的闪一下，而且那一帧里 isStreaming=false、
   * 消息为空，会让"自动保存"逻辑误判成"用户清空了对话"。
   */
  initialMessages?: ChatMessage[];
}) {
  const [messages, setMessages] = useState<ChatMessage[]>(
    () => options.initialMessages ?? [],
  );
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * 服务端状态帧（P2 上下文注入的"正在检索你的文档"）。
   *
   * 瞬态：status 帧到达时设置，第一个 delta / 收尾 / 失败时清掉。
   * 不进消息持久化——历史消息里没有"当时在检索"这种状态。
   */
  const [streamStatus, setStreamStatus] = useState<ChatStreamStatus | null>(null);
  const [totalUsage, setTotalUsage] = useState<ChatUsage>(() =>
    // 历史消息的用量也要计入，否则刷新后顶部用量徽章会归零。
    (options.initialMessages ?? []).reduce<ChatUsage>(
      (acc, m) => ({
        inputTokens: acc.inputTokens + (m.usage?.inputTokens ?? 0),
        outputTokens: acc.outputTokens + (m.usage?.outputTokens ?? 0),
      }),
      { inputTokens: 0, outputTokens: 0 },
    ),
  );

  // 当前进行中的请求控制器；外部调用 stop() 时用它 abort 上游 fetch。
  const abortRef = useRef<AbortController | null>(null);

  /**
   * 当前这一轮的合帧缓冲。
   *
   * 存成 ref 只为一件事：组件卸载时取消挂起的 rAF。
   * 每条 assistant 消息各自一个 buffer，绝不跨轮复用——两段流共用一个会把内容串到一起。
   */
  const bufferRef = useRef<DeltaBuffer | null>(null);

  useEffect(() => {
    return () => {
      // 卸载后 setState 是 no-op，这里真正要的是 cancel rAF，
      // 别让回调打到已经卸载的树上。
      bufferRef.current?.flush();
      bufferRef.current = null;
    };
  }, []);

  /**
   * conversationId 的 ref 副本：发请求时**一律读它**。
   *
   * 它会在会话创建成功后才有值（/c/new 的第一轮是 null），而 sendMessage 的依赖
   * 里刻意没有这一项（否则每次它变化都要重建回调），直接读 options 会拿到
   * 挂载那一刻的旧值 —— 于是"第一轮之后的所有轮次"都白传一个 null。
   */
  const conversationIdRef = useRef<string | null>(options.conversationId ?? null);
  conversationIdRef.current = options.conversationId ?? null;

  /**
   * 会话建好之后补上 id。
   *
   * /c/new 的那条路：`replaceState` 只改地址栏、不会改 React 的 props，
   * 所以外层那个 `conversationId` 恒为 null —— 只有 sync 建完会话才知道真实 id，
   * 得由它回头告诉这里（外层用 effect 调本函数）。引用稳定，可安全进依赖。
   */
  const setConversationId = useCallback((id: string | null) => {
    conversationIdRef.current = id;
  }, []);

  const sendMessage = useCallback(
    async (text: string, images?: MessageImage[], docRefs?: ChatDocRef[]) => {
      const trimmed = text.trim();
      const attached = images && images.length > 0 ? images : undefined;
      const refs = normalizeDocRefs(docRefs);
      const hasRefs = refs.length > 0;
      // 纯图片 / 纯文档引用消息（无文字）是合法的：画板「发给 AI」的默认文案在草稿里，
      // 但用户可能删光文字只发图或只带文档。
      if ((!trimmed && !attached && !hasRefs) || isStreaming) return;

      const userMsg: ChatMessage = {
        id: nid("msg"),
        role: "user",
        content: trimmed || (hasRefs ? DEFAULT_DOC_ONLY_PROMPT : ""),
        images: attached,
        docRefs: hasRefs ? refs : undefined,
        createdAt: Date.now(),
      };
      const assistantMsg: ChatMessage = {
        id: nid("msg"),
        role: "assistant",
        content: "",
        createdAt: Date.now(),
        done: false,
      };

      // 用函数式 setState 拿到最新的 messages 列表，避免闭包陷阱。
      let nextMessages: ChatMessage[] = [];
      setMessages((prev) => {
        nextMessages = [...prev, userMsg, assistantMsg];
        return nextMessages;
      });

      setError(null);
      setIsStreaming(true);
      setStreamStatus(null);

      /**
       * 每帧最多提交一次。
       *
       * delta 到达频率可能高于屏幕刷新率（演示 provider 12ms 一帧 ≈ 83fps，真实网关
       * 突发时更高），超出部分不会多画一帧，只会白跑一遍 `parseBlocks` + markdown 解析。
       * 攒到下一个动画帧一次性追加，视觉上仍是连续吐字。
       */
      const buffer = createDeltaBuffer((text) => {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsg.id ? { ...m, content: m.content + text } : m,
          ),
        );
      }, scheduleFrame);
      bufferRef.current = buffer;

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        // 系统提示词允许按本轮输入现算（按需注入区块清单）。
        const systemPrompt =
          typeof options.systemPrompt === "function"
            ? options.systemPrompt(userMsg.content)
            : options.systemPrompt;

        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            providerId: options.providerId,
            model: options.model,
            // 只为让服务端日志能串起整段对话；后端不拿它做别的。
            ...(conversationIdRef.current
              ? { conversationId: conversationIdRef.current }
              : {}),
            // 只把"用户原始输入 + 助手原始输出"交给后端，不传 usage/id 等 UI 字段。
            // 图片随用户消息一起发（provider 组装成多模态数组；画板方案 §4.2）。
            messages: [
              ...(systemPrompt
                ? [{ role: "system" as const, content: systemPrompt }]
                : []),
              ...[...nextMessages]
                .filter(
                  (m) => m.role === "user" || (m.role === "assistant" && m.done),
                )
                .map((m) => ({
                  role: m.role,
                  content: m.content,
                  ...(m.images && m.images.length > 0 ? { images: m.images } : {}),
                  ...(m.docRefs && m.docRefs.length > 0
                    ? { docRefs: normalizeDocRefs(m.docRefs) }
                    : {}),
                })),
            ],
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          // 服务端在**建流之前**就失败（未配置 Key、限流、参数错误）时回的是
          // JSON 错误体，把它带出来比只显示 HTTP 码有用得多。
          const detail = (await res
            .json()
            .catch(() => null)) as { error?: string } | null;
          throw new Error(detail?.error ?? `聊天流请求失败：HTTP ${res.status}`);
        }

        // 逐行消费 NDJSON。delta 先进合帧缓冲，由 rAF 每帧提交一次。
        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        // 行缓冲与合帧缓冲是两件事，名字必须分开：混用会让 `buffer.push` 打到字符串上。
        let lineBuffer = "";
        let aborted = false;
        const assistantId = assistantMsg.id;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          lineBuffer += decoder.decode(value, { stream: true });
          let sep = lineBuffer.indexOf("\n");
          while (sep !== -1) {
            const line = lineBuffer.slice(0, sep).trim();
            lineBuffer = lineBuffer.slice(sep + 1);
            if (line) {
              try {
                const chunk = JSON.parse(line) as {
                  delta?: string;
                  done?: boolean;
                  usage?: ChatUsage;
                  error?: string;
                  status?: ChatStreamStatus;
                };
                if (chunk.error) {
                  setError(chunk.error);
                }
                // 状态帧：进展示态（气泡等待文案随之切换）。
                if (chunk.status) {
                  setStreamStatus(chunk.status);
                  // 派发任务：把任务挂到这条回答上，正文写完后卡片仍在（B1 内存态，
                  // B2 由 Message.meta 持久化）。状态帧只是触发，不承担存储。
                  const task = taskRefFromStatus(chunk.status);
                  if (task) {
                    setMessages((prev) =>
                      prev.map((m) =>
                        m.id === assistantId ? { ...m, task } : m,
                      ),
                    );
                  }
                }
                if (chunk.delta) {
                  // 第一个正文 delta 到达：阶段提示完成使命，立刻清掉，
                  // 让位给正常渲染（状态只描述"还没开始回答"的空窗）。
                  // 例外：整理完成帧（阶段三 E）与任务派发帧要活到本轮结束——
                  // 完成卡/任务卡在正文上方停留整轮流式期间。
                  setStreamStatus((prev) =>
                    prev?.stage === "wiki_upsert_done" ||
                    prev?.stage === "task_dispatched"
                      ? prev
                      : null,
                  );
                  buffer.push(chunk.delta);
                }
                if (chunk.done) {
                  // 必须先 flush 再标 done：否则最后一次增量还躺在缓冲里，
                  // 消息已经 done，结尾却少几个字。
                  buffer.flush();
                  setMessages((prev) =>
                    prev.map((m) =>
                      m.id === assistantId
                        ? {
                            ...m,
                            done: true,
                            aborted,
                            usage: chunk.usage,
                          }
                        : m,
                    ),
                  );
                  if (chunk.usage) {
                    setTotalUsage((prev) => ({
                      inputTokens:
                        prev.inputTokens + (chunk.usage?.inputTokens ?? 0),
                      outputTokens:
                        prev.outputTokens + (chunk.usage?.outputTokens ?? 0),
                    }));
                  }
                }
              } catch {
                // 不可解析的行忽略：上游可能偶发心跳/统计帧。
              }
            }
            sep = lineBuffer.indexOf("\n");
          }
        }
      } catch (e: unknown) {
        // 无论哪种失败，先把已收到的文本落地：abort 的语义是"保留已吐出的内容"。
        buffer.flush();
        // 主动 abort 走正常路径：把消息标记为 aborted，不算入 error。
        if (
          e instanceof DOMException &&
          e.name === "AbortError"
        ) {
          const assistantId = assistantMsg.id;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId ? { ...m, done: true, aborted: true } : m,
            ),
          );
        } else {
          const message = e instanceof Error ? e.message : String(e);
          setError(message);
        }
      } finally {
        // 兜底：上游断流、没收到 done 帧、解析异常都走这里。
        buffer.flush();
        setIsStreaming(false);
        setStreamStatus(null);
        abortRef.current = null;
        bufferRef.current = null;
        // 收尾这条回答：没有 done 帧时它会一直停在 `done: false`，
        // 界面上的"正在思考… 已等待 Ns"就永远不结束（见 stream-finalize）。
        const assistantId = assistantMsg.id;
        setMessages((prev) => finalizeAssistantMessage(prev, assistantId));
      }
    },
    [options.providerId, options.model, options.systemPrompt, isStreaming],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
    setError(null);
    setTotalUsage({ inputTokens: 0, outputTokens: 0 });
  }, []);

  /**
   * 改一条消息的原文。
   *
   * 就地编辑块之后走这里：块的内容最终存在 message.content 里（它是唯一事实来源），
   * 改它才会触发自动保存、也才会被下一轮模型看到。
   * 只替换目标那一条，其余消息保持原引用，避免整条对话无谓重渲染。
   */
  const editMessageContent = useCallback(
    (messageId: string, content: string) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, content } : m)),
      );
    },
    [],
  );

  return {
    messages,
    setConversationId,
    sendMessage,
    stop,
    reset,
    isStreaming,
    error,
    totalUsage,
    editMessageContent,
    streamStatus,
  };
}