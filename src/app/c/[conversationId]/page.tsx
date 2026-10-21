import { notFound } from "next/navigation";

import { ChatPanel } from "@/components/chat/ChatPanel";
import { prisma } from "@/lib/db";
import { toChatMessage } from "@/lib/db-mappers";
import { ensureExtensions } from "@/lib/extensions/loader";
import { getProvider } from "@/lib/extensions/registry";
import type { ModelOption } from "@/lib/chat/types";

/**
 * 对话主页 /c/[conversationId]
 *
 * 两个入口共用这一个路由：
 *   - `/c/new`      还没有会话，页面上不写库；等用户真的发出第一条消息时才创建。
 *     这样"点开新对话又离开"不会在项目列表里留下一堆空记录。
 *   - `/c/<真实id>` 从数据库恢复历史消息与上次使用的模型，刷新、分享、后退都能还原。
 *
 * 必须 force-dynamic：消息是实时数据，静态化会让用户永远看到构建时的那一份。
 */
export const dynamic = "force-dynamic";

export default async function ConversationPage({
  params,
  searchParams,
}: {
  params: Promise<{ conversationId: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const { conversationId } = await params;
  const { q } = await searchParams;

  const isNew = conversationId === "new";

  const conversation = isNew
    ? null
    : await prisma.conversation.findUnique({
        where: { id: conversationId },
        include: { messages: { orderBy: { createdAt: "asc" } } },
      });

  // 地址栏里是一个不存在的 id：直接 404，而不是悄悄开一段新对话。
  // 后者会让用户以为"我的历史丢了，被替换成了一段空白对话"，非常惊吓。
  if (!isNew && !conversation) notFound();

  return (
    <ChatPanel
      // key 不能少：/c/<id1> → /c/<id2> 是同一个动态路由的参数变化，
      // React 默认会复用组件实例，于是上一段对话的消息会留在屏幕上。
      // 加上 key 强制重挂，ChatPanel 才能用新的 initialMessages 重新初始化。
      key={conversationId}
      title={conversation?.title ?? "新对话"}
      conversationId={conversation?.id ?? null}
      initialMessages={conversation?.messages.map(toChatMessage) ?? []}
      initialModel={
        conversation
          ? await resolveModelOption(conversation.providerId, conversation.modelId)
          : null
      }
      initialPrompt={q}
    />
  );
}

/**
 * 把库里存的 (providerId, modelId) 还原成下拉框需要的展示信息。
 *
 * 若该 Provider 已从扩展里移除（或模型下线），退化为只带 id 的最小选项——
 * 下拉框会直接显示 id，用户仍然看得出"这个会话用的是哪个已不可用的模型"，
 * 而不是看到一个空白下拉框却不知道为什么。
 */
async function resolveModelOption(
  providerId: string,
  modelId: string,
): Promise<ModelOption> {
  ensureExtensions();
  const provider = getProvider(providerId);
  // listModels 允许同步或异步实现（见 ProviderSpec），统一用 Promise.resolve 兼容。
  const models = provider ? await Promise.resolve(provider.listModels()) : [];
  const info = models.find((m) => m.id === modelId);

  return {
    providerId,
    providerDisplayName: provider?.displayName ?? providerId,
    modelId,
    modelDisplayName: info?.displayName ?? modelId,
  };
}
