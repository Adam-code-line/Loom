import type { ZodTypeAny } from "zod";
import type { ReactNode } from "react";

/**
 * BlockSpec is the extension anchor for any block the AI can emit.
 * Users implement this in extensions/blocks/*.ts and the runtime registry
 * will surface it to: block scheduler, system prompt builder, inspector.
 */
export interface BlockSpec<P = unknown> {
  /** Unique, stable identifier, e.g. 'hero', 'chart.line', 'my-org/poll'. */
  kind: string;

  /** Human label shown in the UI. */
  label: string;

  /** Short description used to teach the LLM when to use this block. */
  description: string;

  /** Zod schema validating the block's payload. */
  schema: ZodTypeAny;

  /**
   * Pure renderer. Receives the validated payload.
   *
   * 历史上曾传 `theme` 参数（早期预留给"主题 token 切换"），但内置与示例扩展都直接
   * 走 `var(--loom-*)` CSS 变量，没有任何渲染器读它，于是参数始终为空跑。
   * 为避免误导与无意义的传参，从类型里删除。如未来需要"按主题切换"，应当：
   *   1. 通过 CSS 变量覆写（与工件预览主题一致），或
   *   2. 把主题解析成 listSystems 单独作为 BlockSpec 字段提供。
   */
  render: (props: { payload: P }) => ReactNode;

  /** Optional: a one-liner the LLM uses in few-shot / system prompt. */
  summary?: (payload: P) => string;

  /** Optional: an example payload to seed few-shot prompts. */
  example?: P;

  /** Optional: category used by the inspector / block library. */
  category?: "content" | "data" | "layout" | "media" | "custom";
}

/**
 * 注册表里实际存放的类型。
 *
 * `render` 的参数是逆变位置（contravariant），所以 `BlockSpec<HeroProps>` 并不是
 * `BlockSpec<unknown>` 的子类型——把一批异构的 spec 放进同一个数组 / Map 时会报错。
 * 注册表本身确实是"类型已擦除"的容器，因此在这里把泛型显式抹成 `any`，
 * 而把强类型保留在 extension 作者书写 spec 的那一侧（`BlockSpec<P>`）。
 * 这样调用方（区块库、检视器）仍可通过 `getBlock<P>()` 拿回自己想要的类型。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyBlockSpec = BlockSpec<any>;

/**
 * ProviderSpec is the extension anchor for any LLM provider that Loom routes to.
 * The streamChat method must return an async iterable that yields normalized chunks.
 */
export type ProviderKind =
  | "openai"
  | "anthropic"
  | "google"
  | "openai-compatible";

export interface ModelInfo {
  id: string;
  displayName?: string;
  contextWindow?: number;
  supportsTools?: boolean;
  supportsVision?: boolean;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
}

export interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface StreamChunk {
  /** Incremental text delta. Empty if this chunk carries no text. */
  delta: string;
  /** Optional completion marker when provider signals end-of-turn. */
  done?: boolean;
  /** Optional usage summary, returned on the final chunk. */
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
}

export interface ProviderSpec {
  id: string;
  kind: ProviderKind;
  displayName: string;
  baseUrl?: string;
  /** Returns catalog of models this provider exposes. */
  listModels: () => ModelInfo[] | Promise<ModelInfo[]>;
  /** Streams a chat completion. */
  streamChat: (opts: ChatOptions) => Promise<AsyncIterable<StreamChunk>>;

  /**
   * 该 Provider 当前是否具备调用条件 —— 通常就是"API Key 配了没有"。
   *
   * 为什么需要它：`listModels()` 即使没配 Key 也会返回默认模型清单（这样用户能看到
   * "这家支持哪些模型"）。于是"有模型"并不等于"能用"。前端拿这个字段把不可用的
   * 供应商标出来、并在首屏自动跳过，否则用户第一次发消息必然收到一个 401/配置错误。
   *
   * 未实现时视为可用（纯本地、无需鉴权的 Provider 不必关心它）。
   * 实现必须是纯本地判断，不要发网络请求。
   */
  isConfigured?: () => boolean;
}

/**
 * Theme is the extension anchor for visual identity. Tokens map to CSS variables
 * so all shadcn-style components automatically pick them up.
 */
export interface Theme {
  id: string;
  displayName: string;
  tokens: Record<string, string>;
}
