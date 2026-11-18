import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { docWriteData, toDoc, toDocSummary } from "@/lib/db-mappers";
import { scheduleSemantics } from "@/lib/context/semantics";
import { composeDraft, composeConversationDraft, conversationSection, mergeIntoDoc, appendSection } from "@/lib/documents/compose";
import { snapshotDocument } from "@/lib/documents/revisions";
import { searchDocumentIds } from "@/lib/documents/search";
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
  const user = await requireUser(req);
  const url = new URL(req.url);
  const keyword = (url.searchParams.get("q") ?? "").trim();
  const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
  const skip = (page - 1) * LIST_LIMIT;

  if (keyword) {
    // 有查询词就走分词检索：先拿有序的 id，再按 id 取行（顺序不能丢，那是相关度）。
    // ownerId 进检索条件：只搜自己的文档，total 也是自己范围内的。
    const found = await searchDocumentIds(
      keyword,
      { ownerId: user.id },
      { skip, take: LIST_LIMIT, sort: url.searchParams.get("sort") === "relevance" ? "relevance" : "recent" },
    );
    const rows = await prisma.document.findMany({ where: { id: { in: found.ids } } });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = found.ids
      .map((id) => byId.get(id))
      .filter((row): row is (typeof rows)[number] => Boolean(row));
    return Response.json({
      documents: ordered.map(toDocSummary),
      total: found.total,
      page,
      // 混合检索（P1 §4.3）的命中片段：docId → 片段，前端搜索结果里展示定位。
      chunks: found.chunks,
    });
  }

  const [rows, total] = await Promise.all([
    prisma.document.findMany({
      where: { ownerId: user.id },
      orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      skip,
      take: LIST_LIMIT,
    }),
    prisma.document.count({ where: { ownerId: user.id } }),
  ]);

  return Response.json({ documents: rows.map(toDocSummary), total, page });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{
    messageId: string;
    conversationId: string;
    inbox: boolean;
    includePrompt: boolean;
  }> | null;

  if (
    !body ||
    (typeof body.messageId !== "string" && typeof body.conversationId !== "string")
  ) {
    return jsonError(
      "缺少必要字段：messageId（单条定稿）或 conversationId（整会话定稿）",
    );
  }

  // === 整会话定稿（docs：会话级一键「转文档」）===
  // 语义：确保**每一条**问答都在文档里——已收过的消息（sourceMessageIds 命中）跳过，
  // 只追加缺的部分。所以它可以反复点：单条定稿收过的内容不会被灌第二遍，
  // 而之后新增的问答再点一次就补进来。草稿机制与单条定稿完全同构（同会话一份）。
  if (typeof body.conversationId === "string" && typeof body.messageId !== "string") {
    const conversation = await prisma.conversation.findFirst({
      where: { id: body.conversationId, ownerId: user.id },
      include: {
        messages: {
          where: { role: { in: ["user", "assistant"] } },
          orderBy: { createdAt: "asc" },
          select: { id: true, role: true, content: true },
        },
      },
    });
    if (!conversation) {
      return jsonError(`会话不存在：${body.conversationId}`, 404);
    }
    // 流式未保存的消息不会出现在库里；内容为空的（用户发了空白）不值得占分隔线。
    const messages = conversation.messages.filter((m) => m.content.trim());
    const draft = composeConversationDraft({
      title: conversation.title,
      messages: messages.map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      })),
    });
    if (!draft) return jsonError("这个会话还没有可保存的内容", 422);

    // 草稿区：与单条定稿共用同一份（同会话最多一份，应用侧保证）。
    if (body.inbox) {
      const existing = await prisma.document.findFirst({
        where: {
          ownerId: user.id,
          inbox: true,
          sourceConversationId: conversation.id,
        },
        orderBy: { updatedAt: "desc" },
      });

      if (existing) {
        const prevIds = JSON.parse(existing.sourceMessageIds) as string[];
        let content = existing.content;
        const newIds: string[] = [];
        for (const message of messages) {
          if (prevIds.includes(message.id) || newIds.includes(message.id)) continue;
          const section = conversationSection(message.role as "user" | "assistant", message.content);
          if (!section) continue;
          content = appendSection(content, section);
          newIds.push(message.id);
        }
        // 全部消息都已收过：原样返回，不动时间戳（否则列表会以为"刚改过"）。
        if (newIds.length === 0) {
          return Response.json({ document: toDoc(existing), appended: false });
        }
        const next: Doc = {
          ...toDoc(existing),
          content,
          sourceMessageIds: [...prevIds, ...newIds],
        };
        const write = docWriteData(next);
        const row = await prisma.document.update({
          where: { id: existing.id },
          data: {
            content: write.content,
            blocks: write.blocks,
            // 正文追加了，检索列必须跟着重算，否则新内容搜不到。
            searchText: write.searchText,
            sourceMessageIds: write.sourceMessageIds,
          },
        });
        return Response.json({ document: toDoc(row), appended: true }, { status: 201 });
      }
    }

    const doc = createDoc({
      title: draft.title,
      content: draft.content,
      inbox: body.inbox ?? false,
      sourceConversationId: conversation.id,
      sourceMessageIds: messages.map((m) => m.id),
    });
    const row = await prisma.document.create({
      data: { ...docWriteData(doc), ownerId: user.id },
    });
    await snapshotDocument(row.id, "定稿", user.id);
    scheduleSemantics(row.id, 0);
    return Response.json({ document: toDoc(row) }, { status: 201 });
  }

  // 消息的归属沿会话传导：会话不是你的 → 消息对你不存在。
  const message = await prisma.message.findFirst({
    where: { id: body.messageId, conversation: { ownerId: user.id } },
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
      where: { ownerId: user.id, inbox: true, sourceConversationId: message.conversationId },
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
      const write = docWriteData(next);
      const row = await prisma.document.update({
        where: { id: existing.id },
        data: {
          content: write.content,
          blocks: write.blocks,
          // 正文追加了，检索列必须跟着重算，否则新内容搜不到。
          searchText: write.searchText,
          sourceMessageIds: write.sourceMessageIds,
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

  const row = await prisma.document.create({ data: { ...docWriteData(doc), ownerId: user.id } });
  // 定稿这一刻存一条版本：之后无论怎么改，"最初从对话里定下来的样子"都能找回来。
  await snapshotDocument(row.id, "定稿", user.id);
  // 定稿即生成语义字段（§3.2 的触发点①）：响应不等它，后台异步跑。
  scheduleSemantics(row.id, 0);
  return Response.json({ document: toDoc(row) }, { status: 201 });
});
