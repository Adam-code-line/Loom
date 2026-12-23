import type {
  ChatMessage,
  ConversationKind,
  ConversationKindFilter,
  ConversationSummary,
} from "@/lib/chat/types";

/**
 * 会话取数的 queryKey 与客户端取数函数。
 *
 * 这个模块**不能 import prisma**——它会被客户端组件引用。
 * 服务端那份（直接查库）在 `conversation.server.ts`，两边返回同样的形状。
 */

export type ConversationMeta = {
  id: string;
  title: string;
  providerId: string;
  modelId: string;
  /** 会话类型（知识对话 / 任务对话）：任务对话分流方案 P1。 */
  kind: ConversationKind;
  createdAt: number;
  updatedAt: number;
};

export type ConversationPayload = {
  conversation: ConversationMeta;
  messages: ChatMessage[];
};

/** 缓存粒度 = 一个会话（元信息 + 消息一起，正好对应一次请求）。 */
export function conversationKey(id: string): readonly ["conversation", string] {
  return ["conversation", id] as const;
}

/**
 * 客户端取数：只能走 HTTP（浏览器连不了数据库）。
 *
 * 404 单独抛一个带标记的错，调用方据此渲染"会话不存在"，
 * 而不是笼统的"加载失败"。
 */
export async function fetchConversation(
  id: string,
  signal?: AbortSignal,
): Promise<ConversationPayload> {
  const res = await fetch(`/api/conversations/${id}`, { signal });
  if (res.status === 404) {
    throw new Error(`会话不存在：${id}`);
  }
  if (!res.ok) {
    throw new Error(`加载会话失败：HTTP ${res.status}`);
  }
  return (await res.json()) as ConversationPayload;
}

/** 侧边栏的对话列表：按「全部 / 对话 / 任务」筛选分别缓存（同一个根前缀便于整体失效）。 */
export function conversationsKey(
  filter: ConversationKindFilter = "all",
): readonly ["conversations", ConversationKindFilter] {
  return ["conversations", filter] as const;
}

/** 列表缓存的根前缀：任何写入后用它 invalidate，覆盖所有筛选视图。 */
export const conversationsRootKey = ["conversations"] as const;

export interface ConversationListResult {
  conversations: ConversationSummary[];
  /** 是否还有更早的会话没在本次列表中（§7.2-17：上限要在 UI 诚实标注）。 */
  truncated: boolean;
}

export async function fetchConversations(
  filter: ConversationKindFilter = "all",
  signal?: AbortSignal,
): Promise<ConversationListResult> {
  const res = await fetch(
    `/api/conversations${filter === "all" ? "" : `?kind=${filter}`}`,
    { signal },
  );
  if (!res.ok) {
    throw new Error("历史对话加载失败");
  }
  const data = (await res.json()) as {
    conversations?: ConversationSummary[];
    truncated?: boolean;
  };
  return {
    conversations: data.conversations ?? [],
    truncated: Boolean(data.truncated),
  };
}
