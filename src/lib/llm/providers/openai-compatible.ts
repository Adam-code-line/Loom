import { parseSSE } from "../sse";
import type {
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
          return custom
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
            .map((id) => ({ id, displayName: id }));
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
          messages: chatOpts.messages.map((m) => ({
            role: m.role,
            content: m.content,
          })),
          temperature: chatOpts.temperature ?? 0.7,
          max_tokens: chatOpts.maxTokens,
          stream: true,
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
 * 内部使用 parseSSE 解析帧，对每帧 JSON 解出 choices[0].delta.content。
 */
async function* openAICompatibleChunks(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal | undefined,
): AsyncIterable<StreamChunk> {
  for await (const data of parseSSE(body, signal)) {
    // 个别厂商会在错误时只发一行纯文本 JSON 段，这里用 try 兜底避免单帧坏数据杀死整条流。
    try {
      const json = JSON.parse(data) as {
        choices?: Array<{
          delta?: { content?: string };
          finish_reason?: string | null;
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const choice = json.choices?.[0];
      const delta = choice?.delta?.content ?? "";
      const finish = choice?.finish_reason;
      const usage = json.usage;
      if (delta || finish || usage) {
        yield {
          delta,
          done: finish === "stop" || finish === "length",
          usage: usage
            ? {
                inputTokens: usage.prompt_tokens,
                outputTokens: usage.completion_tokens,
              }
            : undefined,
        };
      }
    } catch {
      // 忽略不可解析的帧：某些网关会在每行末尾追加心跳/统计信息，不应阻断流。
    }
  }
}