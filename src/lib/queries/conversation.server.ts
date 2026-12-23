import type { ConversationPayload } from "@/lib/queries/conversation";

import { prisma } from "@/lib/db";
import { toChatMessage } from "@/lib/db-mappers";

/**
 * 服务端预取用的取数函数：**直接查库，不走 HTTP**。
 *
 * 为什么和客户端那份分开：Prisma Client 只能在 Node 跑，浏览器拿不到。
 * 代价是同一件事有两份实现（见方案文档 §6 的风险表），好处是预取时
 * 省掉一次"服务端请求自己的 API"的往返——那需要绝对 URL，配置上更麻烦。
 *
 * 两份必须返回**同样的形状**，否则 hydrate 出来的数据客户端用不了。
 * 改动数据结构时，两个文件要一起改。
 */
export async function loadConversation(
  id: string,
  ownerId: string,
): Promise<ConversationPayload> {
  // 归属过滤（上线前准备方案 §1.3）：预取也只取自己的会话。
  const row = await prisma.conversation.findFirst({
    where: { id, ownerId },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });

  if (!row) throw new Error(`会话不存在：${id}`);

  return {
    conversation: {
      id: row.id,
      title: row.title,
      providerId: row.providerId,
      modelId: row.modelId,
      kind: row.kind === "task" ? "task" : "chat",
      createdAt: row.createdAt.getTime(),
      updatedAt: row.updatedAt.getTime(),
    },
    messages: row.messages.map(toChatMessage),
  };
}
