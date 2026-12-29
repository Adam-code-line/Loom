import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { attachTaskToConversation } from "@/lib/agent/conversation-link";
import { taskIdsFromMessages } from "@/lib/chat/agent-task";
import {
  deriveBlockRows,
  messageWriteData,
  parseAttachments,
  titleFromPrompt,
} from "@/lib/db-mappers";
import { persistMessageImages } from "@/lib/media/message-image-store";
import { requireUser } from "@/lib/session";
import type { ChatMessage } from "@/lib/chat/types";

/**
 * POST /api/conversations/[id]/messages
 *
 * 入参：{ messages: ChatMessage[], replace?: boolean }
 *
 * 语义是"**声明式同步**"而不是"追加"：
 *   - 客户端在每一轮生成结束后，把"本轮新增的两条消息"发过来（replace 省略）；
 *   - 点「清空」时发空数组 + replace: true，表示"这些就是全部消息了"。
 *
 * 为什么不用"逐条 append"：
 * 客户端 id 由浏览器生成（lib/utils.ts 的 nid），而网络会重试、流会中止、用户会连点。
 * 按 id upsert 让这个接口天然幂等——重复提交同一批消息不会产生重复记录，
 * 也不需要客户端维护"这条到底存过没有"的本地状态。
 *
 * 另一个取舍：**不做"增量校验"**（比如拒绝覆盖已完成的消息）。
 * 因为内容会被"重新生成"这类操作合法地改写，服务端没有足够信息判断哪次是真新的。
 * 真要做冲突控制，应该在消息上加 version 字段，而不是在接口层猜。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id: conversationId } = await ctx.params;
  const body = await readJson(req);
  const params = (body ?? {}) as Partial<{
    messages: ChatMessage[];
    replace: boolean;
  }>;

  if (!Array.isArray(params.messages)) {
    return jsonError("缺少必要字段：messages");
  }

  // 归属校验：往别人会话里写消息 = 会话不存在。
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, ownerId: user.id },
    select: { id: true, title: true, kind: true },
  });
  if (!conversation) {
    return jsonError(`会话不存在：${conversationId}`, 404);
  }

  const incoming = params.messages;

  // replace 模式下，先清掉不在本次集合里的消息（清空 / 重新生成后的收敛）。
  if (params.replace) {
    await prisma.message.deleteMany({
      where: {
        conversationId,
        ...(incoming.length > 0
          ? { id: { notIn: incoming.map((m) => m.id) } }
          : {}),
      },
    });
  }

  for (const message of incoming) {
    if (!message?.id || !message?.role) continue;

    // 防御：同一个 id 落到了别的会话（例如客户端复用了 id），跳过而不是改错地方。
    const existing = await prisma.message.findUnique({
      where: { id: message.id },
      select: { conversationId: true, attachments: true },
    });
    if (existing && existing.conversationId !== conversationId) {
      // eslint-disable-next-line no-console
      console.warn(
        `[loom] 消息 ${message.id} 属于其它会话，已跳过写入`,
      );
      continue;
    }

    // 图片外置（P1）：dataUrl 搬成附件行，JSON 只留附件引用；DB 不再存 base64。
    // 同一消息重复 upsert 时按"同下标 + 同 mime + 同字节"复用旧附件，不重复落盘。
    const persisted = await persistMessageImages(message.images, {
      ownerId: user.id,
      existing: parseAttachments(existing?.attachments ?? null),
    });

    const { id, conversationId: _ignored, ...data } = messageWriteData(
      conversationId,
      { ...message, images: persisted.images },
    );
    // 块索引每次整体重建：解析规则可能升级，增量对齐反而会留下陈旧行。
    const blocks = deriveBlockRows(message.content);

    await prisma.message.upsert({
      where: { id },
      create: { id, conversationId, ...data, blocks: { create: blocks } },
      update: { ...data, blocks: { deleteMany: {}, create: blocks } },
    });
  }

  // 任务对话分流（P1）：消息带 task meta 时把当前会话单向升级为任务会话，
  // 并回绑任务发起会话（/c/new 首轮派发时工具执行早于会话落库，这里是兜底）。
  const taskIds = taskIdsFromMessages(incoming);
  for (const taskId of taskIds) {
    await attachTaskToConversation({
      ownerId: user.id,
      conversationId,
      taskId,
    });
  }

  // 会话标题在首条用户消息落库时自动生成，之后不再覆盖（用户可能已经手动改过）。
  let title = conversation.title;
  if (title === "新对话") {
    const firstUser = incoming.find((m) => m.role === "user");
    if (firstUser?.content) {
      title = titleFromPrompt(firstUser.content);
      await prisma.conversation.update({
        where: { id: conversationId },
        data: { title },
      });
    }
  }

  // 显式 touch updatedAt：否则"只改消息不改会话"时，项目列表的排序不会更新。
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { updatedAt: new Date() },
  });

  const kind =
    conversation.kind === "task" || taskIds.length > 0 ? "task" : "chat";
  return Response.json({ ok: true, title, kind });
});
