/**
 * 对话层共享类型：客户端消息、模型选项、用量统计。
 *
 * 注意：与 src/lib/extensions/types.ts 里 ProviderSpec 的 ChatMessage 字段略有不同——
 * 这里的是"页面态"，带 id / createdAt；ProviderSpec.ChatMessage 是"协议态"，
 * 仅 role + content。两者在 /api/chat 边界处互转。
 */
import type { MessageImage } from "@/lib/extensions/types";
import type { ChatDocRef, ChatDocRefMode } from "./doc-refs";

export type { MessageImage, ChatDocRef, ChatDocRefMode };

export type ChatRole = "user" | "assistant";

export interface ChatUsage {
  inputTokens: number;
  outputTokens: number;
}

/**
 * 服务端推进度的状态帧（P2 上下文注入）：/api/chat 在开始回答前做检索注入，
 * 这段延迟（embedding + 检索，1~3s）里客户端只能看到"正在思考"，分不清
 * 是在查文档还是上游卡了。status 帧把阶段推给前端，气泡据此换文案。
 *
 * 状态帧是**一次性的瞬态信号**：不进消息持久化、第一个 delta 到达即清除。
 *
 * 整理仪式感（智库可感知方案 阶段三 E）追加两个 wiki_upsert 帧：
 * 执行期（title/sources）与完成（outcome/docId/kept/dropped）。done 帧
 * 例外——首个 delta 到达后**不清除**，让"✓ 已放入收件箱"的完成卡在整轮
 * 流式期间可见（流结束后消失；历史回看靠模型转述与 /docs 草稿区）。
 */
export type ChatStreamStatus =
  | { stage: "context_search" }
  | { stage: "context_found"; docs: number }
  | { stage: "wiki_upsert"; title?: string; sources?: number }
  | {
      stage: "wiki_upsert_done";
      title?: string;
      outcome?: "created" | "merged" | "noop";
      docId?: string;
      kept?: number;
      dropped?: number;
    }
  /** 对话里派发了后台任务（dispatch_task）：前端据此渲染任务卡。 */
  | {
      stage: "task_dispatched";
      taskId: string;
      kind: string;
      label?: string;
      goal: string;
    };

/**
 * 一条消息里挂的后台任务引用（B1/B2：对话 → 任务层的状态回流）。
 *
 * 它不是块、也不属于正文：消息内容仍是模型说的话，任务卡是附加在消息上的
 * 状态数据。持久化时走 `Message.meta`，见 docs/05-对话与Agent/对话与Agent边界收敛方案.md D1。
 */
export interface ChatTaskRef {
  id: string;
  kind: string;
  label?: string;
  goal: string;
}

/**
 * 一条对话消息。客户端状态以数组形式保存，发请求时把 user + assistant
 * 序列化成 ProviderSpec.ChatMessage[] 给 /api/chat。
 */
export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  createdAt: number;
  /** 随消息附带的图片（画板「发给 AI」/ 输入栏贴图）。 */
  images?: MessageImage[];
  /** 随消息引用的知识库文档（整篇带入 / 引用检索）；刷新后由 Message.meta 恢复。 */
  docRefs?: ChatDocRef[];
  /** 仅 assistant 消息在使用流式收尾帧时填充。 */
  usage?: ChatUsage;
  /** 流式收尾标记；用于 UI 区分"还在打字"和"已完成"。 */
  done?: boolean;
  /** 该条消息在生成过程中是否被中止。 */
  aborted?: boolean;
  /** 这条回答派发的后台任务（dispatch_task）；刷新后由 Message.meta 恢复。 */
  task?: ChatTaskRef;
}

/**
 * 用户可选择的模型项。Provider 是来自 Registry 的逻辑分类（一组模型）；Model
 * 是 Provider 暴露的具体模型。UI 上以"两级下拉"呈现：先选 Provider，再选 Model。
 */
export interface ModelOption {
  providerId: string;
  providerDisplayName: string;
  modelId: string;
  modelDisplayName?: string;
}

/**
 * 会话类型（任务对话收敛方案 P1）：知识对话（chat） / 任务对话（task）。
 * 首次派发任务成功即把当前会话单向升级为 task，由服务端统一写入口维护。
 */
export const CONVERSATION_KINDS = ["chat", "task"] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];

export function isConversationKind(value: unknown): value is ConversationKind {
  return typeof value === "string" && (CONVERSATION_KINDS as readonly string[]).includes(value);
}

/** 左栏筛选值：全部 / 对话 / 任务。 */
export type ConversationKindFilter = "all" | ConversationKind;

/** 会话关联任务的摘要（左栏状态与置顶用；知识对话为 null）。 */
export interface ConversationTaskSummary {
  id: string;
  kind: string;
  status: string;
  pendingProposals: number;
}

/**
 * 会话列表项：`GET /api/conversations` 的返回结构。
 *
 * 只带"列表够用"的字段（摘要、条数、活跃时间、类型与关联任务摘要），
 * 不装整段消息——侧边栏要渲染几十上百条，把 messages 一起捞出来会白白拖慢首屏。
 */
export interface ConversationSummary {
  id: string;
  title: string;
  providerId: string;
  modelId: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  /** 最后一条消息的截断文本，用作卡片摘要。 */
  preview: string;
  /** 会话类型：知识对话 / 任务对话。 */
  kind: ConversationKind;
  /** 本会话关联任务的摘要（优先进行中 / 待签收 / 失败，否则最近一条）。 */
  task: ConversationTaskSummary | null;
}

export interface ModelCatalog {
  providers: Array<{
    id: string;
    displayName: string;
    baseUrl?: string;
    /**
     * 该供应商是否已配好调用凭据。false 表示"能看到模型清单但一发就报配置错误"，
     * UI 需要显式提示，并在首屏自动跳过它。
     */
    configured?: boolean;
    models: Array<{
      id: string;
      displayName?: string;
      /** 一句话的模型定位；列表只显示名字，这段只在悬停卡片里展示。 */
      description?: string;
      /** 上下文窗口（token 数），悬停卡片里折算成 1M / 128K 这类短标签。 */
      contextWindow?: number;
      /** 是否支持图像理解；悬停卡片里作为能力标签。 */
      supportsVision?: boolean;
      /**
       * 该模型是否支持工具调用（服务端判据是 ModelInfo.supportsTools）。
       * 前端需要它来决定提示词的兜底措辞：能调工具时模型可以"先取签名再用"，
       * 不能时只能走受控降级（见 docs/01-渲染与块管线/组件签名获取策略.md）。
       */
      supportsTools?: boolean;
    }>;
  }>;
}
