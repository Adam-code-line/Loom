import { prisma } from "@/lib/db";
import { notifyActivity } from "@/lib/documents/activity";
import { jsonError, readJson, route } from "@/lib/api";
import {
  canPatchField,
  docVisibleWhere,
  effectiveDocRole,
  loadVisibility,
  type PatchField,
} from "@/lib/documents/access";
import { requireUser } from "@/lib/session";
import { deriveDocumentBlocks, toDoc } from "@/lib/db-mappers";
import { buildSearchText } from "@/lib/search/tokenize";
import { isBriefDoc, isIndexDoc, isTopicDoc, MANUAL_DOC_KINDS, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { parseStringArray } from "@/lib/db-mappers";
import { recordContentUpdate, recordDocumentCreated } from "@/lib/wiki/updates-record";
import { SEMANTICS_DEBOUNCE_MS, scheduleSemantics } from "@/lib/context/semantics";
import { snapshotIfDue } from "@/lib/documents/revisions";
import { deleteDocumentWithAttachments } from "@/lib/documents/delete";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { ensureIndexPage } from "@/lib/wiki/ensure-index";
import { autoPlaceUnplacedTopics } from "@/lib/wiki/index-navigation";
import { emitMembershipSignal } from "@/lib/wiki/membership-signal";
import { logEvent } from "@/lib/observability";
import { parseTags, reconcileManualTagEdit, sameTagSet } from "@/lib/documents/tags";
import { effectiveSources } from "@/lib/wiki/topic-duplication";
import {
  describeTopicConflict,
  findDuplicateTopicTargetInDb,
  toTopicConflictPayload,
} from "@/lib/wiki/topic-guard";

/**
 * /api/documents/[id]
 *
 *   GET    取单份（含正文；阅读页首屏由 RSC 直查，这里给客户端刷新/跳转用）
 *   PATCH  改标题 / 正文 / 置顶 / 标签 / 正式化（inbox → false）
 *          字段按角色分流（PATCH_FIELD_SCOPE）：edit 档接收者只能改标题 / 正文，
 *          整理字段 owner-only（主流程审查 M2）。
 *   DELETE 删除
 *
 * PATCH 收的是**整份 content**（不是块级 diff）：content 是事实来源，
 * 块只是它的派生物；块级编辑最终也要序列化回 content 再提交（见方案 §5.3）。
 * 因此这里没有任何"合并块"的逻辑——收到什么就存什么，blocks 由它现算。
 *
 * 乐观锁（P1）：带上 `baseUpdatedAt` 时先比对，不一致回 409 并附当前文档。
 * 单用户下几乎不会触发，但比"静默覆盖掉另一个标签页的改动"诚实。
 * 检查与写入之间仍有毫秒级窗口（没做事务），够用：这里要防的是人，
 * 不是并发压测。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** 字段名 → 422 文案（Record 穷尽，与 PATCH_FIELD_SCOPE 同域）。 */
const FIELD_LABELS: Record<PatchField, string> = {
  title: "标题",
  content: "正文",
  pinned: "置顶",
  inbox: "草稿状态",
  folderId: "文件夹",
  tags: "标签",
  summary: "摘要",
  docKind: "文档类型",
};

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  // 可见性谓词（团队协作 §四）：我的 OR 共享给我的（view 及以上）；
  // 无权 = 查无此行 = 404（项目惯例无 403）。
  const vis = await loadVisibility(user.id);
  const row = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis) },
  });
  if (!row) return jsonError(`文档不存在：${id}`, 404);
  // 有效角色随详情下发：对话右栏等轻量读面据此决定是否给「编辑正文」入口
  // （写权限仍由 PATCH 自己的归属闸把关，这里只管 UI）。
  const role = await effectiveDocRole(vis, row.id, row.ownerId);
  return Response.json({ document: toDoc(row), role });
});

export const PATCH = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const body = (await readJson(req)) as Partial<{
    title: string;
    content: string;
    pinned: boolean;
    inbox: boolean;
    tags: string[];
    folderId: string | null;
    /** 人工接管语义字段（docs/03-文档系统与协作/上下文系统设计.md §3.2）：改了就停止自动覆盖。 */
    summary: string;
    docKind: string;
    baseUpdatedAt: number;
    /** 草稿转正撞上同源主题页时，人显式选择「仍然转正」。 */
    forceNewTopic: boolean;
  }> | null;

  const data: Record<string, unknown> = {};

  if (typeof body?.title === "string") {
    const title = body.title.trim();
    // 空标题不给过：列表里会出现一条无法辨认的条目。
    if (!title) return jsonError("标题不能为空");
    data.title = title.slice(0, 120);
  }

  if (typeof body?.content === "string") {
    data.content = body.content;
    // 正文变了，派生索引必须跟着重算（否则块数 / 列表摘要会对不上）。
    data.blocks = deriveDocumentBlocks(body.content);
  }

  if (typeof body?.pinned === "boolean") data.pinned = body.pinned;
  if (typeof body?.inbox === "boolean") data.inbox = body.inbox;
  const requestedTags = Array.isArray(body?.tags)
    ? body.tags.filter((tag): tag is string => typeof tag === "string")
    : null;
  if (body && "folderId" in body) data.folderId = body.folderId ?? null;

  // 人工语义字段：值入库 + 永久停止自动覆盖（manual 标记）。
  if (typeof body?.summary === "string") {
    data.summary = body.summary.trim().slice(0, 500);
    data.summaryManual = true;
  }
  if (typeof body?.docKind === "string") {
    // ""（未分类）合法；人工只能选语义五类（主流程审查 M3）——
    // 索引页 / 主题页 / 简报是生成物，手工设置会绕过生成约束。
    const kind = body.docKind;
    if (kind !== "" && !(MANUAL_DOC_KINDS as readonly string[]).includes(kind)) {
      return jsonError("该类型只能由流程生成，不能手工设置");
    }
    data.docKind = kind;
    data.docKindManual = true;
  }

  if (Object.keys(data).length === 0) {
    return jsonError(
      "没有可更新的字段（title / content / pinned / inbox / tags / folderId / summary / docKind）",
    );
  }

  /**
   * 需要读当前行的两种情况，合并成一次查询：
   *   1. 乐观锁要比对 `updatedAt`；
   *   2. 标题 / 正文 / 标签 / 摘要变了，检索列要按**合并后的**值重算
   *      （只改了标题时，正文得从库里取）。
   */
  const touchesSearch =
    typeof body?.title === "string" ||
    typeof body?.content === "string" ||
    Array.isArray(body?.tags) ||
    typeof body?.summary === "string";
  // 归属闸（团队协作 §4.3）：edit 权限或 owner 才能 PATCH——谓词进查询。
  // **无条件先读当前行**：此前只在改标题/正文/标签时才读，只改 pinned/inbox/
  // folderId 的 PATCH 直接 update({ where: { id } })，绕过了归属检查（共享后
  // 就是"view 权限者改别人文档"的提权洞）；现在闸在读取这关，一视同仁。
  const vis = await loadVisibility(user.id);
  const current = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis, "edit") },
  });
  if (!current) return jsonError(`文档不存在：${id}`, 404);

  // 被并页 = 重定向页（合并方案 §4.5）：正文已合入目标页，编辑请去目标页。
  // 用 409 而不是 404：客户端手里有 id，静默 404 会让人以为文档丢了。
  if (current.mergedIntoDocId) {
    return jsonError("这篇主题页已并入另一篇，请到目标主题页编辑", 409);
  }

  /**
   * 字段闸（主流程审查 M2）：读到行只证明「能编辑这份文档」，不证明
   * 「能改每个字段」。edit 档接收者只能碰 title / content；
   * 整理字段（置顶 / 草稿状态 / 文件夹 / 标签 / 摘要 / 类型）owner-only。
   * 整条 422 而不是静默丢弃——静默会让客户端以为保存成功。
   */
  const viewerRole = current.ownerId === user.id ? "owner" : "edit";
  const touchedFields: PatchField[] = [];
  if (typeof body?.title === "string") touchedFields.push("title");
  if (typeof body?.content === "string") touchedFields.push("content");
  if (typeof body?.pinned === "boolean") touchedFields.push("pinned");
  if (typeof body?.inbox === "boolean") touchedFields.push("inbox");
  if (requestedTags) touchedFields.push("tags");
  if (body && "folderId" in body) touchedFields.push("folderId");
  if (typeof body?.summary === "string") touchedFields.push("summary");
  if (typeof body?.docKind === "string") touchedFields.push("docKind");
  const deniedFields = touchedFields.filter((field) => !canPatchField(viewerRole, field));
  if (deniedFields.length > 0) {
    logEvent("doc.patch.field_denied", { docId: id, role: viewerRole, fields: deniedFields });
    return jsonError(
      `这类修改只有文档所有者能做：${deniedFields.map((field) => FIELD_LABELS[field]).join("、")}`,
      422,
    );
  }

  if (current && typeof body?.baseUpdatedAt === "number") {
    if (current.updatedAt.getTime() !== body.baseUpdatedAt) {
      // 409 带当前文档：前端可以直接把最新内容摆到用户面前，而不是只说"失败了"。
      return Response.json(
        { error: "这份文档在别处改过了", document: toDoc(current) },
        { status: 409 },
      );
    }
  }

  /**
   * 标签（P2）：客户端交的是**整份** tags，服务端负责归一 / 去重 / 封顶，
   * 并维护拒绝名单——人删掉的 AI 标签记进 `tagRejected`，下一轮语义生成
   * 就不会把它再加回来。必须放在读过 current 之后：判断"删掉的是不是 AI 建议"
   * 要看 `aiTags` 快照。
   */
  let nextTags: string[] | null = null;
  if (requestedTags) {
    const { tags, rejected } = reconcileManualTagEdit({
      current: parseTags(current.tags),
      next: requestedTags,
      aiTags: parseTags(current.aiTags),
      rejected: parseTags(current.tagRejected),
    });
    nextTags = tags;
    data.tags = JSON.stringify(tags);
    data.tagRejected = JSON.stringify(rejected);
  }

  /**
   * 主题页标题唯一性（Wiki 能力补强 P0-1）：synthesis 页的标题是摄入归并的键，
   * 改名撞上另一篇主题页时，必须让人先决定"并入哪篇"，不能落下两篇同名页。
   * 普通文档不拦（同名笔记是合法场景）。
   */
  const nextTitle = typeof data.title === "string" ? data.title : current.title;
  const nextKind = typeof data.docKind === "string" ? data.docKind : current.docKind;
  if (
    nextKind === TOPIC_DOC_KIND &&
    ((typeof body?.title === "string" && nextTitle !== current.title) ||
      (typeof body?.docKind === "string" && nextKind !== current.docKind))
  ) {
    const clash = await prisma.document.findFirst({
      where: {
        ownerId: current.ownerId,
        docKind: TOPIC_DOC_KIND,
        title: nextTitle,
        id: { not: id },
      },
      select: { id: true, title: true, inbox: true },
    });
    if (clash) {
      return Response.json(
        {
          error: `已存在同名主题页《${clash.title}》，请先决定并入哪一篇`,
          conflict: { docId: clash.id, title: clash.title, inbox: clash.inbox },
        },
        { status: 409 },
      );
    }
  }

  /**
   * 草稿转正闸（`主题页重复编译防护与合并方案` §4.3）：合成草稿转正式是主题页
   * 落库入口之一，必须与签收 new_doc 同一份判据——否则「对话整理 → 转正」
   * 就能绕过判重。排除自身（撞的是别人的页），来源同样按「声明 ∪ 正文引用」算。
   */
  if (current.inbox === true && body?.inbox === false && isTopicDoc(current)) {
    const sources = effectiveSources({
      sourceDocIds: parseStringArray(current.sourceDocIds),
      content: typeof data.content === "string" ? data.content : current.content,
    });
    const duplicate = await findDuplicateTopicTargetInDb(prisma, current.ownerId, {
      title: nextTitle,
      sources,
      excludeDocId: id,
    });
    if (duplicate && body?.forceNewTopic !== true) {
      logEvent("wiki.topic.duplicate_blocked", {
        docId: id,
        target: duplicate.docId,
        matchedBy: duplicate.matchedBy,
      });
      return Response.json(
        {
          error: describeTopicConflict(duplicate),
          conflict: toTopicConflictPayload(duplicate),
        },
        { status: 409 },
      );
    }
    if (duplicate) {
      logEvent("wiki.topic.duplicate_override", {
        docId: id,
        target: duplicate.docId,
        matchedBy: duplicate.matchedBy,
        via: "promote",
      });
    }
  }

  if (current && touchesSearch) {
    data.searchText = buildSearchText({
      title: typeof data.title === "string" ? data.title : current.title,
      content: typeof data.content === "string" ? data.content : current.content,
      summary: typeof data.summary === "string" ? data.summary : current.summary,
      tags: nextTags ?? parseTags(current.tags),
    });
  }

  try {
    const row = await prisma.document.update({ where: { id }, data });
    // 正文变了 → 5s 防抖后重生成语义字段（哈希判据在生成侧兜底：没实质变化不会真跑）。
    // 移出草稿（inbox → false）也必须排：草稿期生成入口全部跳过（省 API 调用），
    // 正式化是它第一次获得语义/切片的时机——不排的话 AI 字段永远不会出现。
    if (typeof body?.content === "string" || body?.inbox === false) {
      scheduleSemantics(id, SEMANTICS_DEBOUNCE_MS);
    }
    // 正文变了 → 双链派生表重算（P3）。**用库里合并后的 content**（PATCH 可能
    // 只带部分字段，标题改名会改变链接解析结果）。
    await syncDocumentLinks(id, current.ownerId, row.content);
    // 索引页跟着主题页走（P1-1）：标题/正文/转正/类型变化都可能改变目录。
    const becamePublished = row.inbox === false && current.inbox === true;
    const touchesWiki =
      typeof body?.title === "string" ||
      typeof body?.content === "string" ||
      typeof body?.inbox === "boolean" ||
      typeof body?.docKind === "string";
    if (becamePublished && isTopicDoc(row)) {
      await autoPlaceUnplacedTopics({
        ownerId: row.ownerId,
        documentIds: [row.id],
        actorId: user.id,
      });
    }
    if (touchesWiki && (isTopicDoc(row) || isTopicDoc(current))) {
      await ensureIndexPage(row.ownerId);
    }
    // L0 归属（B5）：转正 / 标签真的变了 → 判定一次（只记日志，不写来源）。
    const tagsChanged = nextTags !== null && !sameTagSet(parseTags(current.tags), nextTags);
    if (row.inbox === false && (becamePublished || tagsChanged)) {
      emitMembershipSignal(row.ownerId, row.id, becamePublished ? "published" : "tags");
    }
    // 活动流（§5.2 写入点）：接收者改了正文 → 通知 owner。owner 自己编辑
    // 不发（target === actor 跳过）；标题等元信息变更不进活动流（太碎）。
    if (typeof body?.content === "string" && body.content !== current.content) {
      // 自动快照（§6.1）：10 分钟 / 200 字阈值，未到期只做一次轻查询。
      // 不阻塞保存结果的正确性——失败只影响历史，不影响正文落库。
      await snapshotIfDue(id, user.id).catch(() => null);
      await notifyActivity({
        type: "edit",
        documentId: id,
        actorId: user.id,
        targetId: current.ownerId,
        payload: { docTitle: row.title },
      });
    }
    // 知识回流（F1）：草稿不进知识库；转正记「新建」，其余记正文 / 标题变更。
    const briefLike = isBriefDoc(row);
    if (becamePublished) {
      if (!briefLike && !isIndexDoc(row)) {
        await recordDocumentCreated({
          ownerId: row.ownerId,
          documentId: row.id,
          docKind: row.docKind,
          channel: isTopicDoc(row) ? "manual" : "promoted",
          actorId: user.id,
        });
      }
    } else if (
      !row.inbox &&
      !briefLike &&
      (typeof body?.content === "string" || typeof body?.title === "string")
    ) {
      await recordContentUpdate({
        ownerId: row.ownerId,
        documentId: row.id,
        docKind: row.docKind,
        inbox: row.inbox,
        before: {
          title: current.title,
          content: current.content,
          sourceDocIds: parseStringArray(current.sourceDocIds),
        },
        after: {
          title: row.title,
          content: row.content,
          sourceDocIds: parseStringArray(row.sourceDocIds),
        },
        via: "manual",
        actorId: user.id,
      });
    }
    return Response.json({ document: toDoc(row) });
  } catch (e) {
    // P2025 = 记录不存在（文档在别的标签页被删了），比 500 更准确。
    if ((e as { code?: string }).code === "P2025") {
      return jsonError(`文档不存在：${id}`, 404);
    }
    throw e;
  }
});

export const DELETE = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const current = await prisma.document.findFirst({
    where: { id, ownerId: user.id },
    select: { docKind: true, mergedIntoDocId: true },
  });
  // 被并页要保住版本与评论（unmerge 靠它恢复）：不能直接删，
  // 要删先撤销合并，或删目标页后再删（合并方案 §4.5-5）。
  if (current?.mergedIntoDocId) {
    return jsonError("这篇主题页已并入另一篇：请先撤销合并再删除", 409);
  }
  const result = await deleteDocumentWithAttachments({ id, ownerId: user.id });
  if (result.count === 0) return jsonError(`文档不存在：${id}`, 404);
  // 删掉主题页 → 索引目录同步移除该条（P1-1）。
  if (current && isTopicDoc(current)) await ensureIndexPage(user.id);
  return Response.json({ ok: true });
});
