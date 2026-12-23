import { parseSSE } from "../sse";
import type { ProviderSpec, StreamChunk } from "@/lib/extensions/types";
import type { ChatOptions } from "@/lib/extensions/types";

/**
 * Anthropic 官方 Provider。
 *
 * Anthropic 同样支持 SSE，但协议字段和 OpenAI 不一样：
 *   - 事件类型是 message_start / content_block_start / content_block_delta /
 *     content_block_stop / message_delta / message_stop。
 *   - 只有 content_block_delta 帧携带增量文本（delta.text）。
 *   - system 消息必须从 messages 里抽出来，单独放在顶层 system 字段。
 *   - 鉴权用 x-api-key 头，而不是 Authorization: Bearer。
 */
export const anthropicProvider: ProviderSpec = {
  id: "anthropic",
  kind: "anthropic",
  displayName: "Anthropic",
  baseUrl: "https://api.anthropic.com/v1",
  // 是否可用：只看 API Key 是否配置（纯本地判断，不发请求）。
  isConfigured: () => Boolean(process.env.ANTHROPIC_API_KEY),
  listModels: () => [
    {
      id: "claude-sonnet-4-5",
      displayName: "Claude Sonnet 4.5",
      contextWindow: 200_000,
      supportsTools: true,
    },
    {
      id: "claude-opus-4-1",
      displayName: "Claude Opus 4.1",
      contextWindow: 200_000,
      supportsTools: true,
    },
    {
      id: "claude-3-5-sonnet-latest",
      displayName: "Claude 3.5 Sonnet",
      contextWindow: 200_000,
      supportsTools: true,
    },
    {
      id: "claude-3-5-haiku-latest",
      displayName: "Claude 3.5 Haiku",
      contextWindow: 200_000,
      supportsTools: true,
    },
  ],
  async streamChat(opts: ChatOptions): Promise<AsyncIterable<StreamChunk>> {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error(
        "[anthropic] 未配置 ANTHROPIC_API_KEY：请在 .env.local 中填写",
      );
    }
    // Anthropic 协议要求把 system 拆出来放在请求体顶层，其它消息保持 user/assistant。
    const systemMessage = opts.messages.find((m) => m.role === "system")?.content;
    const messages = opts.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));

    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        // Anthropic API 版本必须显式声明，避免上游协议升级带来的静默破坏。
        "anthropic-version": "2023-06-14",
      },
      body: JSON.stringify({
        model: opts.model,
        system: systemMessage,
        messages,
        max_tokens: opts.maxTokens ?? 1024,
        stream: true,
      }),
      signal: opts.signal,
    });

    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `[anthropic] 聊天流请求失败：HTTP ${response.status} ${text.slice(0, 200)}`,
      );
    }
    return parseAnthropicSSE(response.body, opts.signal);
  },
};

/**
 * 把 Anthropic 的事件流翻译成统一 StreamChunk 形状：
 *   - content_block_delta → 文本增量
 *   - message_delta       → 终止信号 + usage
 *   - 其它事件（start / ping / block_stop）忽略
 */
async function* parseAnthropicSSE(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal | undefined,
): AsyncIterable<StreamChunk> {
  // Anthropic 的输入与缓存命中量在 message_start（message.usage）里，
  // 输出量在 message_delta；需要跨帧合并后在收尾帧统一透传（预算治理方案 §4.2）。
  let inputTokens: number | undefined;
  let cachedTokens = 0;
  for await (const data of parseSSE(body, signal)) {
    try {
      const json = JSON.parse(data) as {
        type?: string;
        delta?: { type?: string; text?: string; stop_reason?: string | null };
        message?: {
          usage?: {
            input_tokens?: number;
            cache_read_input_tokens?: number;
            cache_creation_input_tokens?: number;
            output_tokens?: number;
          };
        };
        usage?: {
          input_tokens?: number;
          cache_read_input_tokens?: number;
          output_tokens?: number;
        };
      };
      if (json.type === "content_block_delta") {
        const text = json.delta?.text ?? "";
        if (text) yield { delta: text };
      } else if (json.type === "message_start") {
        const u = json.message?.usage;
        if (u) {
          // Anthropic 的 input_tokens 不含缓存部分；总输入 = 非缓存 + 缓存读 + 缓存写。
          cachedTokens = u.cache_read_input_tokens ?? 0;
          inputTokens =
            (u.input_tokens ?? 0) +
            cachedTokens +
            (u.cache_creation_input_tokens ?? 0);
        }
      } else if (json.type === "message_delta") {
        // message_delta 帧通常会带最终 usage，并在 stop_reason != null 时收尾。
        const stopReason = json.delta?.stop_reason;
        const u = json.usage;
        const mergedInput = u?.input_tokens ?? inputTokens;
        const mergedCached = u?.cache_read_input_tokens ?? cachedTokens;
        yield {
          delta: "",
          done: stopReason != null,
          usage: u
            ? {
                inputTokens: mergedInput,
                outputTokens: u.output_tokens,
                ...(mergedCached > 0 ? { cachedTokens: mergedCached } : {}),
              }
            : undefined,
        };
      }
    } catch {
      // 忽略不可解析的帧，避免上游心跳破坏整条流。
    }
  }
}