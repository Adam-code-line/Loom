import type { ComponentType, ReactNode } from "react";
import type { ZodTypeAny } from "zod";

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
   * 可编辑面（docs/01-渲染与块管线/块编辑方案.md §3，P1）：一个比 `schema` **更窄**的 Zod
   * schema，只声明"允许用户就地改的字段"。编辑面板用它生成表单，未声明
   * 则回退全量 schema。
   *
   * 为什么是独立 schema 而不是字段黑名单：收窄往往伴随**形状变化**
   * （scene3d 的 objects 条目只留 name/color/scale 等正交字段，剔除
   * position/params），声明一份窄 schema 比在渲染层做字段过滤诚实得多，
   * Zod 自己保证"列出来的字段都是合法形状"。
   *
   * 只影响人的编辑界面；AI 产出端 schema 恒为全量——产出与编辑各司其职。
   */
  editSchema?: ZodTypeAny;

  /**
   * 自定义编辑器（docs/01-渲染与块管线/块编辑方案.md §3）：完全接管编辑面板的表单区，
   * 供自动表单表达不了的重组形态用（canvas 的文字标注散在 ops 数组里，
   * 聚合成"标注列表"比逐条 JSON 好编辑得多；component 的委托编辑）。
   *
   * 面板仍持有草稿与保存闸门（safeParse + diffProps + editValidate），
   * 自定义编辑器只负责把 draft 改出来——通过 `setField` 写回顶层字段
   * （如 `ops` 整组替换），不绕过校验。
   */
  edit?: ComponentType<CustomBlockEditorProps>;

  /**
   * 自定义编辑器的**追加校验**（保存闸门，docs/01-渲染与块管线/块编辑方案.md §4）。
   *
   * 为什么 schema 校验不够：component 的 props 在产出 schema 里是
   * `z.record(z.any())`——任何内层值都能过；但写回去的 props 在下一轮解析时
   * 会被目标块的 schema 拒绝，整块退化成源码。声明了 editValidate 的 spec，
   * 面板在 schema 校验**之后**追加调用它，返回的字段级报错（键与面板
   * errors 一致，可用 `props.${field}` 指向委托层字段）与 schema 报错合并
   * 展示、同样拦住保存。返回 null / 空对象 = 通过。
   */
  editValidate?: (draft: Record<string, unknown>) => Record<string, string> | null;

  /**
   * 编辑面板底部的追问引导（docs/01-渲染与块管线/块编辑方案.md §8-3）：可编辑面收窄后，
   * 告诉用户"结构性的修改去哪"。按块类型写不同的示例话术。
   */
  editHint?: string;

  /**
   * Pure renderer. Receives the validated payload.
   *
   * 历史上曾传 `theme` 参数（早期预留给"主题 token 切换"），但内置与示例扩展都直接
   * 走 `var(--loom-*)` CSS 变量，没有任何渲染器读它，于是参数始终为空跑。
   * 为避免误导与无意义的传参，从类型里删除。如未来需要"按主题切换"，应当：
   *   1. 通过 CSS 变量覆写（与页面区块的 --loom-* 语义变量一致），或
   *   2. 把主题解析成 listSystems 单独作为 BlockSpec 字段提供。
   */
  render: (props: { payload: P }) => ReactNode;

  /** Optional: a one-liner the LLM uses in few-shot / system prompt. */
  summary?: (payload: P) => string;

  /** Optional: an example payload to seed few-shot prompts. */
  example?: P;

  /** Optional: category used by the inspector / block library. */
  category?: "content" | "data" | "layout" | "media" | "custom";

  /**
   * 内部块：由宿主产出（例如解析器的 degraded 卡），模型不直接写这种围栏。
   *
   * 用途只有一条——把它们从"示例自检 / 提示词"里排除。它们没有也不该有
   * example（给了 example 反而会教模型产出它）；其余能力（渲染分发、
   * 分享页 / 文档页的降级兜底）与普通块完全一样。
   */
  internal?: boolean;
}

/** 自定义编辑器（BlockSpec.edit）拿到的 props：面板持有草稿，编辑器只改它。 */
export interface CustomBlockEditorProps {
  /** 面板的当前草稿（内容层 props + 用户改动）。只读，改动经 setField。 */
  draft: Record<string, unknown>;
  /** 写回一个顶层字段（如 "ops" 整组替换）。面板负责报错清理。 */
  setField: (key: string, next: unknown) => void;
  /**
   * 保存闸门产生的字段级报错（key → 消息）。自动表单的键就是字段 key；
   * 委托编辑这类嵌套形态用 `props.${field}` 指向内层字段。编辑器自行决定
   * 展示位置（面板的汇总条始终会显示总数）。
   */
  errors?: Record<string, string>;
  /**
   * 块实例 id（对话/文档里唯一）。需要"编辑面板 ↔ 块本体"联动状态的编辑器
   * （canvas 图元选中总线）拿它当 key；component 委托渲染的画布没有实例 id，
   * 编辑器据此降级为本地态。
   */
  blockId?: string;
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
// eslint-disable-next-line -- 注册表容器类型擦除，见上方说明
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
  /**
   * 一句话的模型定位（上下文大小 / 侧重能力）。**不要塞进 displayName**：
   * displayName 是列表里那一行名字，带上说明会在窄面板里被截断；
   * 这里的内容只在选择器的悬停卡片里展示。
   */
  description?: string;
  contextWindow?: number;
  supportsTools?: boolean;
  supportsVision?: boolean;
}

/**
 * 一条消息附带的图片（画板「发给 AI」的 PNG、输入栏贴图）。
 *
 * 两种形态共存（图片存储与加载策略方案 §3.3）：
 *   - `dataUrl`：历史数据与降级回退，provider 组装请求时合成多模态数组；
 *   - `attachmentId`：新数据（落库即外置），字节在站内附件里，请求组装前由服务端还原。
 * 两者同时存在时以 `attachmentId` 为准（渲染与解析同口径）。
 */
export interface MessageImage {
  mimeType: string;
  /** base64 data URL（历史数据 / 上传失败时的回退）。 */
  dataUrl?: string;
  /** 站内附件引用（`POST /api/uploads` 或落库时外置得到）。 */
  attachmentId?: string;
  /** 像素宽高（有就用于缩略图占位，没有不推断）。 */
  width?: number | null;
  height?: number | null;
  /**
   * 图片说明（P2 图片画廊引入时附带）：模型不支持视觉时用它兜底，
   * 让"引入对话"至少带上可读的图片信息。持久化照常（attachments JSON）。
   */
  caption?: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
  /** 随消息附带的图片（仅 user 消息实际使用）。存储层不存 content 数组，图片走独立通道。 */
  images?: MessageImage[];
  /** 助手消息里带的工具调用（多步循环时回传给上游用）。 */
  toolCalls?: ToolCallRequest[];
  /** tool 消息对应哪一次调用。 */
  toolCallId?: string;
  /**
   * 思考模式下的思维链原文（DeepSeek `reasoning_content`）。
   *
   * 只对**发生过工具调用**的 assistant 消息是必需的：DeepSeek 要求这类消息的
   * `reasoning_content` 在后续所有请求里原样回传，缺了就 HTTP 400
   * （api-docs.deepseek.com/guides/thinking_mode#tool-calls）。不调用工具的
   * assistant 消息带上也会被上游忽略，所以只在拿到思维链时才填。
   */
  reasoning?: string;
}

export interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** 本次可调用的工具。Provider 负责翻译成自家协议并回报调用事件。 */
  tools?: ToolDefinition[];
}

export interface StreamChunk {
  /** Incremental text delta. Empty if this chunk carries no text. */
  delta: string;
  /**
   * 思考增量（DeepSeek `delta.reasoning_content`）。界面不渲染，只在多步循环里
   * 累积成 `ChatMessage.reasoning` 回传给上游（见 ChatMessage.reasoning）。
   */
  reasoning?: string;
  /** Optional completion marker when provider signals end-of-turn. */
  done?: boolean;
  /** Optional usage summary, returned on the final chunk. */
  usage?: {
    inputTokens?: number;
    /** 命中 prompt cache 的输入 token（inputTokens 的子集；缺失按 0 退化全价）。 */
    cachedTokens?: number;
    outputTokens?: number;
  };
  /**
   * 一次**完整**的工具调用。
   *
   * 上游是逐字节吐参数的（arguments 是一段一段的 JSON 片段），但消费方
   * （/api/chat）只需要"拼好的那一次调用"，所以拼装由 Provider 完成，
   * 这里一次性给出。参数解析不了的调用直接丢弃，不让坏参数流到工具里。
   */
  toolCall?: ToolCallRequest;
}

/* ----------------------------- 工具 ----------------------------- */

/** 一次工具调用：模型请求 → 服务端执行 → 结果回传（多步循环时要用 id 对应）。 */
export interface ToolCallRequest {
  /** 调用 id。上游给的就沿用，没有就由调用方生成一个短 id。 */
  id: string;
  name: string;
  args: unknown;
}

/**
 * 工具执行结果，二选一：
 *
 *   - `block`：服务端据此生成围栏写进回复流——这是"块由工具产出"的落点，
 *     模型不用手写 JSON，也就不会再把裸 JSON 吐在正文里。
 *   - `text`：作为工具结果回传给模型，让它继续（多步）。参数校验失败时
 *     正是走这条路：把错误说清楚，模型有机会自己改对。
 */
export type ToolResult =
  | { block: { kind: string; payload: Record<string, unknown> } }
  | {
      text: string;
      /**
       * 给宿主（/api/chat）的结构化附言：模型读 text，宿主读 meta。
       * wiki_upsert 用它把 outcome / docId 带给状态帧（整理卡的真实数据源，
       * 智库可感知方案 阶段三 E），不再让前端从转述文字里猜。
       */
      meta?: Record<string, unknown>;
    };

/**
 * 工具执行的调用方上下文（智库实施方案 任务 1.1）。
 *
 * emit_* 是纯函数（参数进、块出）用不到它；**服务端写库类工具**（wiki_upsert）
 * 必须知道"这次调用是谁发起的"，否则无从落库。由 /api/chat 在执行循环里传入，
 * 一律来自已验证的会话用户——工具自己不做鉴权，也不接受模型提供的身份。
 */
export interface ToolExecContext {
  /** 发起调用的用户 id：写库类工具的归属依据。 */
  ownerId: string;
  /** 发起调用的会话 id（/c/new 首轮可能没有）：文档溯源用。 */
  conversationId?: string;
}

/**
 * 工具扩展锚点：模型可以调用它，拿到"自己生成不出来的东西"
 * （真实数据 / 计算 / 外部 API），或让服务端代为产出块。
 *
 * 与 BlockSpec 一样走 Registry：用户写在 `src/extensions/tools/` 下注册，
 * 就会自动出现在给模型的工具清单里，也会自动进入 /api/chat 的执行循环。
 */
export interface ToolSpec<A = Record<string, unknown>> {
  /** 唯一名，模型用它来调用。建议动词开头：emit_table / query_sales。 */
  name: string;
  /** 给模型看的说明：什么时候该调、调用了会发生什么。 */
  description: string;
  /**
   * 参数的 Zod schema。一份 schema 两处用：
   *   - 转成 JSON Schema 发给模型（见 lib/schema/zod-json-schema）
   *   - 在服务端校验模型给回来的参数（模型经常写错，校验住了才能自愈）
   */
  parameters: ZodTypeAny;
  execute: (args: A, ctx?: ToolExecContext) => ToolResult | Promise<ToolResult>;
}

/* ----------------------------- 扩展包 ----------------------------- */

/**
 * 宿主能提供哪些能力。
 *
 * "能力"是包与宿主之间的契约：包声明"我需要 network"，宿主说"我有/我没有"。
 * 为什么要这一层：扩展作者写的往往是"有外部依赖"的功能（调 API、读库、看图），
 * 而宿主的运行环境不一定允许。没有声明机制时，这类扩展只能**静默失效**——
 * 注册成功、出现在清单里、一调用就崩。声明了就能在加载阶段降级，并把原因说清楚。
 */
export type Capability = "network" | "storage" | "tools" | "vision";

/**
 * 一个扩展包：一组扩展（块 / Provider / 主题 / 工具）+ 一份声明。
 *
 * 为什么要"包"这一层：单个 registerBlock 只能表达"加一个块"，表达不了
 * "这几个东西是一组、同进同退、依赖同一个外部能力"。包让"装/不装"成为
 * 一次决定，也让"为什么没生效"有地方回答。
 *
 * register() 由包自己实现（在里面调 registerBlock / registerTool 等），
 * 这样包可以按需决定注册什么——能力不足时宿主根本不会调用它。
 */
export interface ExtensionPack {
  /** 唯一 id，同时也是"禁用"与"能力申请"的键。 */
  id: string;
  name: string;
  version: string;
  description?: string;
  /** 需要宿主提供的能力；缺一个就不激活（降级，并写明原因）。 */
  requires?: Capability[];
  register(): void;
}

/** 发给模型的工具描述（已转成 JSON Schema，因此与具体供应商协议无关）。 */
export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema object。 */
  parameters: Record<string, unknown>;
}

/**
 * 注册表里实际存放的工具类型。
 *
 * 与 AnyBlockSpec 同理：`execute` 的参数是逆变位置，异构的 ToolSpec 放不进
 * 同一个 Map，所以在容器这一层把泛型抹成 any，强类型留给扩展作者那一侧。
 */
// eslint-disable-next-line -- 容器层类型擦除，见上方说明
export type AnyToolSpec = ToolSpec<any>;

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
