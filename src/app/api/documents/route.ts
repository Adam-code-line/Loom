import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { docWriteData, toDoc, toDocSummary } from "@/lib/db-mappers";
import { composeDraft, mergeIntoDoc } from "@/lib/documents/compose";
import { createDoc } from "@/lib/documents/types";
import type { Doc } from "@/lib/documents/types";

/**
 * GET  /api/documents?q=   文档列表（不含正文，只给摘要）
 * POST /api/documents      从一条消息「存为文档」
 *
 * 为什么定稿放在服务端：标题、提问取舍、Inbox 去重都要读库
 * （这条消息的 role、它的上一条用户消息、这个会话已有的草稿），
 * 客户端手里没有这些，硬做就得先拉一遍会话。
 *
 * 一条硬规矩：**定稿即断开**。写进去的是 content 的副本，
 * 源消息之后被编辑 / 重新生成 / 删除，都不影响这份文档（决策 #3）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 列表上限：个人文档规模，一屏够用；真要分页是 P2 的事。 */
const LIST_LIMIT = 200;

export const GET = route(async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const keyword = (url.searchParams.get("q") ?? "").trim();

  const rows = await prisma.document.findMany({
    // 搜索先走服务端 contains（P0 不建索引）：文档没过百时这是最省事的正确做法。
    // tsvector / MiniSearch 见 docs/文档系统方案.md §4.3。
    where: keyword
      ? {
          OR: [
            { title: { contains: keyword, mode: "insensitive" } },
            { content: { contains: keyword, mode: "insensitive" } },
          ],
        }
      : undefined,
    orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
    take: LIST_LIMIT,
  });

  return Response.json({ documents: rows.map(toDocSummary) });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const body = (await readJson(req)) as Partial<{
    messageId: string;
    inbox: boolean;
    includePrompt: boolean;
  }> | null;

  if (!body?.messageId || typeof body.messageId !== "string") {
    return jsonError("缺少必要字段：messageId");
  }

  const message = await prisma.message.findUnique({
    where: { id: body.messageId },
    include: { conversation: { select: { id: true, title: true } } },
  });
  if (!message) return jsonError(`消息不存在：${body.messageId}`, 404);

  // 「附上提问」只对回答有意义：用户自己的消息前面那条还是用户消息，引用了反而奇怪。
  const prompt =
    message.role === "assistant"
      ? (
          await prisma.message.findFirst({
            where: {
              conversationId: message.conversationId,
              role: "user",
              createdAt: { lte: message.createdAt },
            },
            orderBy: { createdAt: "desc" },
            select: { content: true },
          })
        )?.content ?? null
      : null;

  const draft = composeDraft({
    answer: message.content,
    prompt,
    conversationTitle: message.conversation.title,
    includePrompt: body.includePrompt,
  });
  if (!draft) return jsonError("这条消息没有正文，存不了文档", 422);

  // 草稿区：同一会话最多一份（应用侧保证，不加唯一索引——它只是个 UI 概念）。
  if (body.inbox) {
    const existing = await prisma.document.findFirst({
      where: { inbox: true, sourceConversationId: message.conversationId },
      orderBy: { updatedAt: "desc" },
    });

    if (existing) {
      const merged = mergeIntoDoc(
        {
          content: existing.content,
          sourceMessageIds: JSON.parse(existing.sourceMessageIds) as string[],
        },
        message.id,
        draft.content,
      );

      // 已经在草稿里：直接返回，不更新时间戳（否则列表会以为"刚改过"）。
      if (!merged.appended) {
        return Response.json({ document: toDoc(existing), appended: false });
      }

      const next: Doc = {
        ...toDoc(existing),
        content: merged.content,
        sourceMessageIds: merged.sourceMessageIds,
      };
      const row = await prisma.document.update({
        where: { id: existing.id },
        data: {
          content: next.content,
          blocks: docWriteData(next).blocks,
          sourceMessageIds: docWriteData(next).sourceMessageIds,
        },
      });
      return Response.json({ document: toDoc(row), appended: true }, { status: 201 });
    }
  }

  const doc = createDoc({
    title: draft.title,
    content: draft.content,
    inbox: body.inbox ?? false,
    sourceConversationId: message.conversation.id,
    sourceMessageIds: [message.id],
  });

  const row = await prisma.document.create({ data: docWriteData(doc) });
  return Response.json({ document: toDoc(row) }, { status: 201 });
});
