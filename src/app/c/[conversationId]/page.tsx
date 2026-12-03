import { notFound, redirect } from "next/navigation";
import { HydrationBoundary, dehydrate } from "@tanstack/react-query";

import { ChatPanel } from "@/components/chat/ChatPanel";
import { AppShell } from "@/components/layout/AppShell";
import { prisma } from "@/lib/db";
import { sessionUser } from "@/lib/session";
import { makeQueryClient } from "@/lib/query-client";
import { conversationKey } from "@/lib/queries/conversation";
import { loadConversation } from "@/lib/queries/conversation.server";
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

  // 归属过滤（上线前准备方案 §1.3）：middleware 已把无 cookie 的访客送去 /login，
  // 这里再取一次真实会话——cookie 存在但会话已失效时送登录页而非 404（可恢复）。
  const user = await sessionUser();
  if (!user) {
    const next = isNew ? "/c/new" : `/c/${conversationId}`;
    redirect(`/login?next=${encodeURIComponent(next)}`);
  }

  // 消息不在这里取了：改由客户端 useQuery 拿（服务端预取 + hydrate，见下）。
  // 这里只回答两件事：会话在不在、标题与模型这类元信息是什么。
  const conversation = isNew
    ? null
    : await prisma.conversation.findFirst({
        where: { id: conversationId, ownerId: user.id },
        select: { id: true, title: true, providerId: true, modelId: true },
      });

  // 地址栏里是一个不存在的 id：直接 404，而不是悄悄开一段新对话。
  // 后者会让用户以为"我的历史丢了，被替换成了一段空白对话"，非常惊吓。
  if (!isNew && !conversation) notFound();

  // SSR 预取：queryFn 直接查库（不产生网络请求），结果 dehydrate 后随 HTML
  // 下发，客户端 useQuery 首帧就命中——刷新和分享进来都不用等。
  const queryClient = makeQueryClient();
  if (conversation) {
    // 用 query() 而不是 prefetchQuery()：后者在 v5.105.0 已标记 @deprecated，
    // 官方器给的替代就是 query() + 自己吞掉错误。
    // 预取失败不该拦住渲染——客户端 useQuery 会自己重试，并有错误态兜底。
    await queryClient
      .query({
        queryKey: conversationKey(conversation.id),
        queryFn: () => loadConversation(conversation.id, user.id),
      })
      .catch(() => {});
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <AppShell>
        <ChatPanel
          // 这里**不加 key**：/c/<id1> → /c/<id2> 是同一个动态路由的参数变化，
          // React 会复用组件实例——这正是我们要的（侧边栏的搜索词、展开状态、
          // 滚动位置因此跨对话保留）。取数靠 useQuery 的 queryKey，它会自己换数据。
          //
          // 真正需要重挂的只有消息流：`useChatStream` 的消息状态是
          // `useState(() => initialMessages)`，只在挂载那一刻读一次。那个 key 加在
          // ChatPanel 内部的 ChatStream 上——范围收在那里，别再放大到这里。
          title={conversation?.title ?? "新对话"}
          conversationId={conversation?.id ?? null}
          initialModel={
            conversation
              ? await resolveModelOption(
                  conversation.providerId,
                  conversation.modelId,
                )
              : null
          }
          initialPrompt={q}
        />
      </AppShell>
    </HydrationBoundary>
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
