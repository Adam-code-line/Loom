import { ChatPanel } from "@/components/chat/ChatPanel";
import { AppShell } from "@/components/layout/AppShell";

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
  const initialPrompt = typeof q === "string" ? q.trim() : undefined;

  return (
    <AppShell>
      <ChatPanel title="新对话" initialPrompt={initialPrompt} />
    </AppShell>
  );
}