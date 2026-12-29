import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { docWriteData, parseAttachments, toDoc } from "@/lib/db-mappers";
import { scheduleSemantics } from "@/lib/context/semantics";
import { composeDraft, composeConversationDraft, mergeConversationSections, mergeIntoDoc, titleFromAnswer } from "@/lib/documents/compose";
import { logEvent } from "@/lib/observability";
import { claimInlineAttachments, externalizeInlineImages } from "@/lib/documents/image-externalize";
import { snapshotDocument } from "@/lib/documents/revisions";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { loadDocListPage } from "@/lib/documents/list";
import { MANUAL_DOC_KINDS } from "@/lib/documents/taxonomy";
import { createDoc } from "@/lib/documents/types";
import type { Doc } from "@/lib/documents/types";
import { scanBlockSpans } from "@/lib/chat/blocks-parser";
import { recordDocumentCreated } from "@/lib/wiki/updates-record";

/**
 * GET  /api/documents?q=   文档列表（不含正文，只给摘要）
 * POST /api/documents      存为文档（四种形态，按 body 字段分派）：
 *
 *   1. { conversationId }         整会话定稿（增量补全）
 *   2. { messageId }              整条回答定稿
 *   3. { messageId, blockId }     单块定稿（工件退役 §7.1 的块级补位：
 *                                 服务端按 blockId 定位原始围栏保真入库，
 *                                 去重键 messageId#blockId，同消息多块可分别进同一草稿）
 *   4. { title, content }         直接写入（工件转文档等迁移路径的落库点，
 *                                 内容由调用方给齐，服务端只做归属/非空校验）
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

/**
 * 定稿统一收尾（P2 图片画廊）：把正文里的内联 base64 图搬成附件并回写正文。
 *
 * 为什么不用重算派生列：blocks / searchText / 向量都先过 `stripInlineImages`，
 * 内联与外置两种形态派生结果逐字相同；只换 content 本身。
 * 返回最新正文（没有可外置的图就原样返回）。
 */
async function settleInlineImages(
  row: { id: string; content: string },
  ownerId: string,
): Promise<string> {
  const result = await externalizeInlineImages(row.content, { ownerId, documentId: row.id });
  const content = result.saved > 0 ? result.content : row.content;
  if (result.saved > 0) {
    await prisma.document.update({ where: { id: row.id }, data: { content } });
  }
  // 消息图片落库即外置（P1）：正文里的附件引用要归属到本篇，才会进画廊。
  await claimInlineAttachments(content, { ownerId, documentId: row.id });
  return content;
}

/**
 * 直接写入的落库（形态④）：与定稿同款（建稿 → 版本快照 → 语义调度）。
 * 由 to-document 端点与块级迁移路径共用，规则不抄两份。
 */
async function createDocumentDirect(
  userId: string,
  title: string,
  content: string,
  docKind?: string,
): Promise<Doc> {
  const doc = createDoc({
    title: title.trim().slice(0, 40) || "未命名文档",
    content,
    inbox: false,
  });
  const row = await prisma.document.create({
    data: { ...docWriteData(doc), ownerId: userId, ...(docKind ? { docKind } : {}) },
  });
  // 定稿收尾：内联图外置成附件（进图片画廊），再存版本。
  const finalContent = await settleInlineImages(row, userId);
  await snapshotDocument(row.id, "定稿", userId);
  scheduleSemantics(row.id, 0);
  await syncDocumentLinks(row.id, userId, finalContent); // 双链派生表重算（P3）
  await recordDocumentCreated({
    ownerId: userId,
    documentId: row.id,
    docKind: row.docKind,
    channel: "manual",
    actorId: userId,
  });
  return toDoc({ ...row, content: finalContent });
}

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const url = new URL(req.url);
  const keyword = (url.searchParams.get("q") ?? "").trim();
  const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
  const skip = (page - 1) * LIST_LIMIT;

  // 读路径口径统一走共享读模型（主流程审查 M6）：默认不含草稿；
  // 侧栏 / 命令面板这类「含草稿」的消费方必须显式传 inbox=all（逐行标草稿）。
  const inbox = url.searchParams.get("inbox") === "all" ? ("all" as const) : ("exclude" as const);
  // 来源对话过滤：对话右栏「当前对话产出」只取本对话沉淀的文档；
  // 权限仍由共享读模型的 ownerId 收口，参数只收窄范围，不扩权。
  const sourceConversationId = (url.searchParams.get("sourceConversationId") ?? "").trim();
  const result = await loadDocListPage(
    {
      ownerId: user.id,
      ...(sourceConversationId ? { sourceConversationId } : {}),
    },
    keyword,
    {
      skip,
      take: LIST_LIMIT,
      sort: url.searchParams.get("sort") === "relevance" ? "relevance" : "recent",
      inbox,
    },
  );

  return Response.json({
    documents: result.docs,
    total: result.total,
    page,
    // 混合检索（P1 §4.3）的命中片段：docId → 片段，前端搜索结果里展示定位。
    ...(result.chunks ? { chunks: result.chunks } : {}),
  });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{
    messageId: string;
    conversationId: string;
    blockId: string;
    title: string;
    content: string;
    inbox: boolean;
    includePrompt: boolean;
    /** 仅形态④（直接写入）可用：人工可设类型白名单（MANUAL_DOC_KINDS）。 */
    docKind: string;
  }> | null;

  // === 形态④：直接写入（工件转文档等迁移路径）。 ===
  if (body && typeof body.content === "string" && !body.messageId && !body.conversationId) {
    const content = body.content.trim();
    if (!content) return jsonError("content 不能为空", 422);
    // 类型只收人工白名单：索引页 / 主题页 / 简报是流程产物，手造会绕过生成约束（M3）。
    const requestedKind = typeof body.docKind === "string" ? body.docKind.trim() : "";
    if (requestedKind && !(MANUAL_DOC_KINDS as readonly string[]).includes(requestedKind)) {
      return jsonError(`不支持的文档类型：${requestedKind}`, 422);
    }
    const doc = await createDocumentDirect(
      user.id,
      typeof body.title === "string" ? body.title : "未命名文档",
      content,
      requestedKind || undefined,
    );
    return Response.json({ document: doc }, { status: 201 });
  }

  // === 形态③：单块定稿（块级「存为文档」）。 ===
  if (body && typeof body.messageId === "string" && typeof body.blockId === "string") {
    return saveSingleBlock(user.id, body.messageId, body.blockId, body.inbox ?? true);
  }

  if (
    !body ||
    (typeof body.messageId !== "string" && typeof body.conversationId !== "string")
  ) {
    return jsonError(
      "缺少必要字段：messageId（单条定稿）/ conversationId（整会话定稿）/ content（直接写入）",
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
          // attachments 是用户贴图的独立列（与 content 分离），定稿必须带上。
          select: { id: true, role: true, content: true, attachments: true },
        },
      },
    });
    if (!conversation) {
      return jsonError(`会话不存在：${body.conversationId}`, 404);
    }
    // 流式未保存的消息不会出现在库里；既没文字也没图的空白消息不值得占分隔线。
    // 用户贴图存在 attachments（与 content 分离）：纯图消息（只发了一张画板草图）
    // 以前在这里被整条丢掉，定稿后就只剩 AI 的回答没有"我画了什么"。
    const messages = conversation.messages
      .map((m) => ({
        id: m.id,
        role: m.role as "user" | "assistant",
        content: m.content,
        images: parseAttachments(m.attachments ?? null),
      }))
      .filter((m) => Boolean(m.content.trim()) || (m.images?.length ?? 0) > 0);
    const draft = composeConversationDraft({ title: conversation.title, messages });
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
        // 按时间序合并（主流程审查 M4）：快路径追加 / 逐字校验后重排 /
        // 不匹配则降级追加。降级是保守的预期行为，但必须留痕（§5.9）。
        const merged = mergeConversationSections(
          { content: existing.content, sourceMessageIds: prevIds },
          messages,
        );
        if (merged.fallback) {
          logEvent("doc.merge.reorder_fallback", {
            docId: existing.id.slice(0, 8),
            reason: merged.fallback,
            prev: prevIds.length,
            total: messages.length,
          });
        }
        // 全部消息都已收过：原样返回，不动时间戳（否则列表会以为"刚改过"）。
        if (!merged.appended) {
          return Response.json({ document: toDoc(existing), appended: false });
        }
        const next: Doc = {
          ...toDoc(existing),
          // 追加进来的新图（用户贴图）当场外置成附件，正文不落 base64。
          content: (
            await externalizeInlineImages(merged.content, {
              ownerId: user.id,
              documentId: existing.id,
            })
          ).content,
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
        await syncDocumentLinks(existing.id, user.id, write.content); // 双链派生表重算（P3）
        // 追加进来的图（消息外置后的附件引用）归属到本篇，才会进画廊。
        await claimInlineAttachments(write.content, {
          ownerId: user.id,
          documentId: existing.id,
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
    // 定稿收尾：整会话里的用户贴图外置成附件（进图片画廊），再存版本。
    const content = await settleInlineImages(row, user.id);
    await snapshotDocument(row.id, "定稿", user.id);
    scheduleSemantics(row.id, 0);
    await syncDocumentLinks(row.id, user.id, content); // 双链派生表重算（P3）
    await recordDocumentCreated({
      ownerId: user.id,
      documentId: row.id,
      docKind: row.docKind,
      channel: "conversation",
      actorId: user.id,
    });
    return Response.json({ document: toDoc({ ...row, content }) }, { status: 201 });
  }

  // 消息的归属沿会话传导：会话不是你的 → 消息对你不存在。
  const message = await prisma.message.findFirst({
    where: { id: body.messageId, conversation: { ownerId: user.id } },
    include: { conversation: { select: { id: true, title: true } } },
  });
  if (!message) return jsonError(`消息不存在：${body.messageId}`, 404);

  // 「附上提问」只对回答有意义：用户自己的消息前面那条还是用户消息，引用了反而奇怪。
  const promptRow =
    message.role === "assistant"
      ? await prisma.message.findFirst({
          where: {
            conversationId: message.conversationId,
            role: "user",
            createdAt: { lte: message.createdAt },
          },
          orderBy: { createdAt: "desc" },
          // 提问里的图片也要进文档：与整会话定稿同一条通道。
          select: { content: true, attachments: true },
        })
      : null;

  const draft = composeDraft({
    answer: message.content,
    prompt: promptRow?.content ?? null,
    promptImages: parseAttachments(promptRow?.attachments ?? null),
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
        // 追加进来的用户贴图当场外置成附件（正文不落 base64）。
        content: (
          await externalizeInlineImages(merged.content, {
            ownerId: user.id,
            documentId: existing.id,
          })
        ).content,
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
      await syncDocumentLinks(existing.id, user.id, write.content); // 双链派生表重算（P3）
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
  // 定稿收尾：提问里的贴图外置成附件（进图片画廊），再存版本。
  const content = await settleInlineImages(row, user.id);
  await syncDocumentLinks(row.id, user.id, content); // 双链派生表重算（P3）
  // 定稿这一刻存一条版本：之后无论怎么改，"最初从对话里定下来的样子"都能找回来。
  await snapshotDocument(row.id, "定稿", user.id);
  // 定稿即生成语义字段（§3.2 的触发点①）：响应不等它，后台异步跑。
  scheduleSemantics(row.id, 0);
  await recordDocumentCreated({
    ownerId: user.id,
    documentId: row.id,
    docKind: row.docKind,
    channel: "conversation",
    actorId: user.id,
  });
  return Response.json({ document: toDoc({ ...row, content }) }, { status: 201 });
});

/**
 * 形态③：单块定稿（工件退役 §7.1 的块级「存为文档」落库）。
 *
 * 按 blockId 定位块的**原始围栏**（scanBlockSpans 的 raw 保真入库）——
 * 块 id 是确定性的（blk_<kind>_<offset>，偏移相对该消息），服务端重解析
 * 就能找回去，客户端不用传原文。已知的去重口径（注释在案，不静默处理）：
 *   - 整条消息已存过（sourceMessageIds 命中 messageId）→ 再存单块视为已收，
 *     不重复追加；
 *   - 反向（先存单块再存整条）整条分支只查 messageId 键，会把已收的块再灌
 *     一遍——P0 接受该限制（块级键是 P0 新增，历史草稿里不存在）。
 */
async function saveSingleBlock(
  userId: string,
  messageId: string,
  blockId: string,
  inbox: boolean,
): Promise<Response> {
  const message = await prisma.message.findFirst({
    where: { id: messageId, conversation: { ownerId: userId } },
    include: { conversation: { select: { id: true, title: true } } },
  });
  if (!message) return jsonError(`消息不存在：${messageId}`, 404);

  const spans = scanBlockSpans(message.content);
  const span = spans.find((s) => (s.kind ? `blk_${s.kind}_${s.start}` : `blk_md_${s.start}`) === blockId);
  if (!span) {
    return jsonError("块不存在：消息内容可能已经变过，刷新后再试", 404);
  }
  const section = span.raw.trim();
  if (!section) return jsonError("这一块没有可保存的内容", 422);

  // 草稿去重键：messageId#blockId（同一条消息的多个块可分别进同一份草稿）。
  const blockKey = `${messageId}#${blockId}`;
  if (inbox) {
    const existing = await prisma.document.findFirst({
      where: { ownerId: userId, inbox: true, sourceConversationId: message.conversationId },
      orderBy: { updatedAt: "desc" },
    });

    if (existing) {
      const prevIds = JSON.parse(existing.sourceMessageIds) as string[];
      // 整条消息已经存过：内容已在草稿里，单块再存不再追加。
      if (prevIds.includes(messageId) || prevIds.includes(blockKey)) {
        return Response.json({ document: toDoc(existing), appended: false });
      }
      const merged = mergeIntoDoc(
        { content: existing.content, sourceMessageIds: prevIds },
        blockKey,
        section,
      );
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
          searchText: write.searchText,
          sourceMessageIds: write.sourceMessageIds,
        },
      });
      await syncDocumentLinks(existing.id, userId, merged.content); // 双链派生表重算（P3）
      return Response.json({ document: toDoc(row), appended: true }, { status: 201 });
    }
  }

  // 没有草稿 → 新建一份。标题取块内容，取不到用会话标题兜底（titleFromAnswer
  // 会滤掉围栏行/JSON 行，纯块内容不会取到 "chart" 这种垃圾标题）。
  const doc = createDoc({
    title: titleFromAnswer(section, message.conversation.title || "未命名文档"),
    content: section,
    inbox,
    sourceConversationId: message.conversation.id,
    sourceMessageIds: [blockKey],
  });
  const row = await prisma.document.create({ data: { ...docWriteData(doc), ownerId: userId } });
  await snapshotDocument(row.id, "定稿", userId);
  scheduleSemantics(row.id, 0);
  await syncDocumentLinks(row.id, userId, doc.content); // 双链派生表重算（P3）
  await recordDocumentCreated({
    ownerId: userId,
    documentId: row.id,
    docKind: row.docKind,
    channel: "conversation",
    actorId: userId,
  });
  return Response.json({ document: toDoc(row) }, { status: 201 });
}
