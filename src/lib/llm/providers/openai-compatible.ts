import { parseSSE } from "../sse";
import type {
  ChatMessage,
  ChatOptions,
  ModelInfo,
  ProviderSpec,
  StreamChunk,
} from "@/lib/extensions/types";

/**
 * OpenAI-兼容 Provider 工厂选项。
 *
 * 凡是兼容 OpenAI Chat Completions 流式协议的供应商（OpenAI 官方 / DeepSeek /
 * Ollama / 火山方舟 / 智谱 / 月之暗面 等）都可以用本工厂一键接入，避免每家写一套样板。
 */
export interface OpenAICompatibleFactoryOptions {
  /** Provider 唯一 ID，注册到中央 Registry 时使用。 */
  id: string;
  /** Registry 中的分类：OpenAI 官方填 'openai'，其余兼容厂家填 'openai-compatible'。 */
  kind: ProviderSpec["kind"];
  /** 给人看的展示名（中文/英文皆可）。 */
  displayName: string;
  /** 服务地址（不含尾部斜杠），形如 https://api.openai.com/v1。 */
  baseUrl: string;
  /**
   * 读取哪个（哪些）环境变量名作为 API Key，例如 OPENAI_API_KEY / DEEPSEEK_API_KEY。
   * 传数组时按顺序取第一个有值的：同一家厂商常有多个习惯命名
   * （如 Google 同时有 GEMINI_API_KEY 与 GOOGLE_API_KEY），
   * 这样用户填哪个都能用，不需要在文档里做二选一的"仪式"。
   */
  apiKeyEnv: string | string[];
  /** 默认模型列表：未配置模型环境变量时使用。 */
  defaultModels: ModelInfo[];
  /** 可选：自定义模型列表（逗号分隔），覆盖 defaultModels。 */
  modelEnv?: string;
  /**
   * 可选：环境变量名。配了它，且该变量为 `"1"` 时，`modelEnv` 列出的模型会带上
   * `supportsTools: true`。
   *
   * 只给自定义网关用：内置厂家的模型能力是已知的，写死在 `defaultModels` 里；
   * 而自定义网关背后到底是谁我们探测不到，只能让用户自己声明。
   * 声明错了也不会坏——网关不认 `tools` 会 400，`/api/chat` 自动去掉工具重试
   * 并记住结论（见 `lib/chat/tool-gate.ts`）。
   */
  modelSupportsToolsEnv?: string;
}

/** 按声明顺序找到第一个已配置的 API Key；全都没配则返回 undefined。 */
function readApiKey(names: string | string[]): string | undefined {
  const list = Array.isArray(names) ? names : [names];
  for (const name of list) {
    const value = process.env[name];
    if (value) return value;
  }
  return undefined;
}

/** 把候选环境变量名拼成人类可读的提示，例如 "GEMINI_API_KEY 或 GOOGLE_API_KEY"。 */
function describeKeyNames(names: string | string[]): string {
  return (Array.isArray(names) ? names : [names]).join(" 或 ");
}

/**
 * 创建一个 OpenAI-兼容 Provider 实现。
 *
 * 返回的对象可直接传给 registerProvider()，本项目其它代码只与 ProviderSpec 接口耦合，
 * 不依赖具体 SDK（@ai-sdk/openai 等只在用户扩展层里选用）。
 */
export function createOpenAICompatibleProvider(
  opts: OpenAICompatibleFactoryOptions,
): ProviderSpec {
  return {
    id: opts.id,
    kind: opts.kind,
    displayName: opts.displayName,
    baseUrl: opts.baseUrl,

    // 是否可用：只看 API Key 是否配置，纯本地判断，不做任何网络请求。
    isConfigured(): boolean {
      return Boolean(readApiKey(opts.apiKeyEnv));
    },

    // 列出模型：优先读取用户通过环境变量配置的列表（逗号分隔），否则用 defaultModels。
    listModels(): ModelInfo[] {
      if (opts.modelEnv) {
        const custom = process.env[opts.modelEnv];
        if (custom) {
          // 自定义清单里的模型"支不支持工具"只能问用户（见 modelSupportsToolsEnv 的注释）；
          // 不声明就当不支持——宁可让模型手写围栏，也不要给网关发它不认的字段。
          const supportsTools = opts.modelSupportsToolsEnv
            ? process.env[opts.modelSupportsToolsEnv] === "1"
            : undefined;
          return custom
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
            .map((id) => ({ id, displayName: id, supportsTools }));
        }
      }
      return opts.defaultModels;
    },

    // 流式聊天：把 ChatOptions 翻译成 OpenAI Chat Completions 流式请求，
    // 然后把响应里的 SSE 帧解析回统一的 StreamChunk 形状。
    async streamChat(chatOpts: ChatOptions): Promise<AsyncIterable<StreamChunk>> {
      const apiKey = readApiKey(opts.apiKeyEnv);
      if (!apiKey) {
        throw new Error(
          `[${opts.id}] 未配置 API Key：请在 .env.local 中填写 ${describeKeyNames(opts.apiKeyEnv)}`,
        );
      }
      const url = `${opts.baseUrl.replace(/\/$/, "")}/chat/completions`;
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: chatOpts.model,
          messages: chatOpts.messages.map(toUpstreamMessage),
          temperature: chatOpts.temperature ?? 0.7,
          max_tokens: chatOpts.maxTokens,
          stream: true,
          // 只在调用方确实给了工具时才带上：给不支持 tools 的网关发这个字段
          // 可能直接 400，所以"要不要发"由上层按模型能力决定（见 /api/chat）。
          ...(chatOpts.tools && chatOpts.tools.length > 0
            ? {
                tools: chatOpts.tools.map((t) => ({
                  type: "function",
                  function: {
                    name: t.name,
                    description: t.description,
                    parameters: t.parameters,
                  },
                })),
                tool_choice: "auto",
              }
            : {}),
        }),
        signal: chatOpts.signal,
      });

      // 服务端返回错误时优先把上游的报错体带上，方便排错。
      if (!response.ok || !response.body) {
        const text = await response.text().catch(() => "");
        throw new Error(
          `[${opts.id}] 聊天流请求失败：HTTP ${response.status} ${text.slice(0, 200)}`,
        );
      }

      return openAICompatibleChunks(response.body, chatOpts.signal);
    },
  };
}

/**
 * 把 OpenAI 兼容 SSE 帧（`data: {json}`）翻译回统一 StreamChunk 形状。
 *
 * 除了文本增量，还要处理工具调用：它的参数（`arguments`）是**一段一段**到的
 * （可能一帧只有 "{"），名字也可能只在首帧出现。所以这里按 index 累积，
 * 等收到 `finish_reason === "tool_calls"` 再一次性产出完整的调用。
 *
 * 拼出来的 arguments 如果 JSON.parse 不了就整条丢弃：坏参数流到工具里只会
 * 让工具崩溃或产出半个块，不如当作这次调用没发生。
 */
async function* openAICompatibleChunks(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal | undefined,
): AsyncIterable<StreamChunk> {
  /** index → 正在拼的那次调用。 */
  const pending = new Map<number, { id: string; name: string; args: string }>();

  for await (const data of parseSSE(body, signal)) {
    // 个别厂商会在错误时只发一行纯文本 JSON 段，这里用 try 兜底避免单帧坏数据杀死整条流。
    try {
      const json = JSON.parse(data) as {
        choices?: Array<{
          delta?: {
            content?: string;
            /** DeepSeek 思考模式的思维链增量（见 types.ts ChatMessage.reasoning）。 */
            reasoning_content?: string;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
          finish_reason?: string | null;
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          /** OpenAI / 网关口径：缓存命中是 prompt_tokens 的子集。 */
          prompt_tokens_details?: { cached_tokens?: number };
          /** DeepSeek 口径：缓存命中 token（同样是 prompt_tokens 的子集）。 */
          prompt_cache_hit_tokens?: number;
        };
      };
      const choice = json.choices?.[0];
      const delta = choice?.delta;
      const text = delta?.content ?? "";
      const reasoning = delta?.reasoning_content ?? "";
      const finish = choice?.finish_reason;
      const usage = json.usage;

      // 累积工具调用片段
      for (const tc of delta?.tool_calls ?? []) {
        const index = tc.index ?? 0;
        const prev = pending.get(index) ?? { id: "", name: "", args: "" };
        pending.set(index, {
          id: tc.id || prev.id,
          name: tc.function?.name || prev.name,
          args: prev.args + (tc.function?.arguments ?? ""),
        });
      }

      if (text) yield { delta: text };
      // 思维链单独一帧吐出：消费方（/api/chat 与 agent 循环）把它挂到 assistant
      // 消息上，下一轮请求原样带回——DeepSeek 在带工具调用的轮次缺了它直接 400。
      if (reasoning) yield { delta: "", reasoning };

      if (finish === "tool_calls") {
        const ordered = [...pending.entries()].sort((a, b) => a[0] - b[0]);
        pending.clear();
        for (const [, call] of ordered) {
          let args: unknown = {};
          try {
            args = call.args ? JSON.parse(call.args) : {};
          } catch {
            continue;
          }
          yield {
            delta: "",
            toolCall: {
              // 上游没给 id 时造一个：多步回传要靠它把结果对应回这次调用。
              id: call.id || `call_${call.name}`,
              name: call.name,
              args,
            },
          };
        }
      }

      const done = finish === "stop" || finish === "length";
      if (done || usage) {
        const cached =
          usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens;
        yield {
          delta: "",
          done,
          usage: usage
            ? {
                inputTokens: usage.prompt_tokens,
                outputTokens: usage.completion_tokens,
                ...(typeof cached === "number" && cached > 0 ? { cachedTokens: cached } : {}),
              }
            : undefined,
        };
      }
    } catch {
      // 忽略不可解析的帧：某些网关会在每行末尾追加心跳/统计信息，不应阻断流。
    }
  }
}

/**
 * 把统一的 ChatMessage 映射成上游消息。
 *
 * 多步工具循环要靠两个 OpenAI 专属字段（其余供应商也照抄这套）：
 *   - assistant 消息上的 `tool_calls`（模型请求了哪些调用）
 *   - tool 消息上的 `tool_call_id`（这条结果对应哪次调用）
 * 没有它们，模型在第二步就不知道自己刚才调了什么。
 */
function toUpstreamMessage(m: ChatMessage): Record<string, unknown> {
  // 多模态：带图的消息把 content 从字符串升级为 OpenAI 的分块数组
  // （docs/02-3D与世界块/画板方案.md §4.2）。上游认不认这个形状是模型/网关自己的事——
  // 只对声明了 supportsVision 的模型发图（闸门在 /api/chat 的 applyImageContext）。
  if (m.images && m.images.length > 0) {
    const parts: Record<string, unknown>[] = [];
    if (m.content) parts.push({ type: "text", text: m.content });
    for (const img of m.images) {
      parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
    }
    const out: Record<string, unknown> = { role: m.role, content: parts };
    if (m.toolCalls && m.toolCalls.length > 0) {
      out.tool_calls = m.toolCalls.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
      }));
    }
    if (m.toolCallId) out.tool_call_id = m.toolCallId;
    if (m.reasoning) out.reasoning_content = m.reasoning;
    return out;
  }

  const out: Record<string, unknown> = { role: m.role, content: m.content };

  if (m.toolCalls && m.toolCalls.length > 0) {
    out.tool_calls = m.toolCalls.map((c) => ({
      id: c.id,
      type: "function",
      function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
    }));
  }
  if (m.toolCallId) out.tool_call_id = m.toolCallId;
  // 思考链回传（DeepSeek thinking mode）：带工具调用的 assistant 消息必须原样带上，
  // 否则下一轮 400；不调工具的轮次上游会忽略这个字段。
  if (m.reasoning) out.reasoning_content = m.reasoning;

  return out;
}