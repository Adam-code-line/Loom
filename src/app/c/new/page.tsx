import { ChatPanel } from "@/components/chat/ChatPanel";
import type { ImageAttachRef } from "@/lib/chat/input-inject";
import { resolveDefaultChatModel } from "@/lib/chat/model-option.server";
import { loadVisibility } from "@/lib/documents/access";
import { loadGalleryItem } from "@/lib/media/gallery";
import { redirectToLogin, sessionUser } from "@/lib/session";

/**
 * 新对话页 `/c/new`。
 *
 * 入口来自首页表单 `action="/c/new"`：浏览器以 GET 提交，q=... 出现在 query string。
 * 拿到 query 后立即作为首条用户消息发起请求；标题固定为"新对话"。
 *
 * `?image=<附件id>`（图片画廊「问问 AI」）：服务端按可见性取到这张图，
 * 交给输入栏预挂（图片 + 来源文档引用），**不自动发送**——用户补完问题再发。
 */
export default async function NewConversationPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; image?: string }>;
}) {
  const { q, image } = await searchParams;
  // middleware 只探 cookie 存在性；cookie 过期/失效时在这里补一道真实会话校验，
  // 与 /c/[conversationId] 一致——否则会渲染一个发不出请求的空白对话。
  const user = await sessionUser();
  if (!user) {
    const next = new URLSearchParams();
    if (q) next.set("q", q);
    if (image) next.set("image", image);
    const suffix = next.toString();
    return redirectToLogin(suffix ? `/c/new?${suffix}` : "/c/new");
  }
  const initialPrompt = typeof q === "string" ? q.trim() : undefined;

  // 深链预挂图：不可见 / 不存在就当没传（不报错，正常开新对话）。
  let initialImage: ImageAttachRef | undefined;
  if (image) {
    const item = await loadGalleryItem(image, await loadVisibility(user.id));
    if (item) {
      initialImage = {
        attachmentId: item.attachmentId,
        name: item.originalName,
        mimeType: item.mime,
        docId: item.docId,
        docTitle: item.docTitle,
      };
    }
  }

  return (
    <ChatPanel
      title="新对话"
      initialPrompt={initialPrompt}
      initialImage={initialImage}
      // Auto 在模型目录到达前的落点：服务端按"第一个已配置供应商"算好，
      // 避免首屏把请求发给没配 Key 的默认供应商（公网只配 qwen 的典型场景）。
      fallbackModel={await resolveDefaultChatModel()}
    />
  );
}