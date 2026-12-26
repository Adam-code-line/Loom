import { ChatPanel } from "@/components/chat/ChatPanel";
import { resolveDefaultChatModel } from "@/lib/chat/model-option.server";
import { redirectToLogin, sessionUser } from "@/lib/session";

/**
 * 新对话页 `/c/new`。
 *
 * 入口来自首页表单 `action="/c/new"`：浏览器以 GET 提交，q=... 出现在 query string。
 * 拿到 query 后立即作为首条用户消息发起请求；标题固定为"新对话"。
 */
export default async function NewConversationPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  // middleware 只探 cookie 存在性；cookie 过期/失效时在这里补一道真实会话校验，
  // 与 /c/[conversationId] 一致——否则会渲染一个发不出请求的空白对话。
  const user = await sessionUser();
  if (!user) {
    return redirectToLogin(q ? `/c/new?q=${encodeURIComponent(q)}` : "/c/new");
  }
  const initialPrompt = typeof q === "string" ? q.trim() : undefined;

  return (
    <ChatPanel
      title="新对话"
      initialPrompt={initialPrompt}
      // Auto 在模型目录到达前的落点：服务端按"第一个已配置供应商"算好，
      // 避免首屏把请求发给没配 Key 的默认供应商（公网只配 qwen 的典型场景）。
      fallbackModel={await resolveDefaultChatModel()}
    />
  );
}