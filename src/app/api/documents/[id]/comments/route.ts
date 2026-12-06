import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { notifyActivities } from "@/lib/documents/activity";
import { requireUser } from "@/lib/session";

/**
 * /api/documents/[id]/comments —— 块级评论（团队协作方案 §5.1 / §七，P1）。
 *
 *   GET   评论流（view 档可读——能看文档就能看旁注）；
 *   POST  发评论（comment 档及以上；owner 天然可评）。
 *
 * 块定位是**锚点三元组**（seq/kind/hash）而非块 id——§十一-1 已验证块 id
 * 是字符偏移的位置型 id（blk_md_<at>），前置编辑必漂移；失配降级（整篇评论）
 * 在渲染层做，这里只存锚点。anchor 缺省 = 整篇评论。
 *
 * @ 提及按 §十一-3 收窄口径：POST body 里的结构化 userId 数组
 * （UI 是表单选人，不解析正文），写进 mentions 列 + 顺手发 mention 活动。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BODY_MAX = 2000;

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  // 读评论 = 读文档的旁注：view 档过闸（撤共享后评论随之不可见，验收①）。
  const vis = await loadVisibility(user.id);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis) },
    select: { id: true, ownerId: true },
  });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);

  const rows = await prisma.documentComment.findMany({
    where: { documentId: id },
    orderBy: { createdAt: "asc" },
  });

  // 未读（C2）：只看"上次看过之后、别人发的"评论；自己发的不算未读。
  // 无游标 = 全部已读——老用户第一次进入不会被历史评论刷出一屏未读。
  const readState = await prisma.documentReadState.findUnique({
    where: { documentId_userId: { documentId: id, userId: user.id } },
    select: { lastReadAt: true },
  });
  const unreadCount = readState
    ? await prisma.documentComment.count({
        where: {
          documentId: id,
          authorId: { not: user.id },
          createdAt: { gt: readState.lastReadAt },
        },
      })
    : 0;

  // 作者名字批量解析（评论流要显示"谁说的"，user 表不建外键关系）。
  const authorIds = [...new Set(rows.map((r) => r.authorId))];
  const users = authorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: authorIds } },
        select: { id: true, name: true, email: true },
      })
    : [];
  const nameById = new Map(users.map((u) => [u.id, u.name || u.email || "（用户已注销）"]));

  // @ 提及候选（§十一-3 表单选人，不解析正文）：owner + 被 user 授予的
  // 授权对象。**随评论流下发**而不是让前端调 /shares——那路是 owner/edit
  // 闸，view/comment 接收者会被 404 挡住；团队授权不进候选（@ 只对人）。
  const shareRows = await prisma.documentShare.findMany({
    where: { documentId: id, subjectType: "user" },
    select: { subjectId: true },
  });
  const candidateIds = [...new Set([doc.ownerId, ...shareRows.map((s) => s.subjectId)])];
  const candidates = candidateIds.length
    ? await prisma.user.findMany({
        where: { id: { in: candidateIds } },
        select: { id: true, name: true, email: true },
      })
    : [];

  return Response.json({
    unreadCount,
    mentionOptions: candidates.map((u) => ({
      id: u.id,
      label: u.name || u.email || "（用户已注销）",
    })),
    comments: rows.map((r) => {
      let anchor: {
        /** 旧锚点（span 下标）；新块级锚点没有该项。 */
        seq?: number;
        kind: string;
        hash: string;
        hint?: string;
        quote?: string;
        prefix?: string;
        suffix?: string;
        start?: number;
        end?: number;
      } | null = null;
      // 新块级锚点没有 blockSeq，但仍要下发（kind + hash + quote）。
      if (r.blockKind !== null && r.blockHash !== null) {
        anchor = {
          ...(r.blockSeq !== null ? { seq: r.blockSeq } : {}),
          kind: r.blockKind,
          hash: r.blockHash,
          ...(r.blockHint ? { hint: r.blockHint } : {}),
          // 引文锚点 v2（旧评论没有，字段自然缺席）。
          ...(r.anchorQuote ? { quote: r.anchorQuote } : {}),
          ...(r.anchorPrefix ? { prefix: r.anchorPrefix } : {}),
          ...(r.anchorSuffix ? { suffix: r.anchorSuffix } : {}),
          // 选区锚点 v3（旧评论没有）。
          ...(r.anchorStart !== null ? { start: r.anchorStart } : {}),
          ...(r.anchorEnd !== null ? { end: r.anchorEnd } : {}),
        };
      }
      return {
        id: r.id,
        body: r.body,
        authorId: r.authorId,
        author: nameById.get(r.authorId) ?? "（用户已注销）",
        anchor,
        parentId: r.parentId,
        mentions: JSON.parse(r.mentions) as string[],
        resolved: r.resolved,
        createdAt: r.createdAt.getTime(),
        mine: r.authorId === user.id,
      };
    }),
  });
});

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const body = (await readJson(req)) as Partial<{
    body: string;
    anchor: {
      /** 旧锚点带 span 下标；新块级锚点不带。 */
      seq?: number;
      kind: string;
      hash: string;
      hint?: string;
      quote?: string;
      prefix?: string;
      suffix?: string;
      start?: number;
      end?: number;
    } | null;
    mentions: string[];
    /** 回复：父评论 id（必须属于同一篇文档）。 */
    parentId?: string | null;
  }> | null;

  // 写评论 = comment 档及以上（§4.3）；owner 顶格天然通过。
  const vis = await loadVisibility(user.id);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis, "comment") },
    select: { id: true, ownerId: true },
  });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);

  const text = typeof body?.body === "string" ? body.body.trim() : "";
  if (!text) return jsonError("评论内容不能为空");
  if (text.length > BODY_MAX) return jsonError(`评论最长 ${BODY_MAX} 字`);

  // 锚点：kind + hash 齐了就存（新块级锚点没有 seq；旧锚点 seq 非负才存）。
  // 半截锚点等于没有，渲染层好判定。
  const a = body?.anchor;
  const legacySeq = a && Number.isInteger(a.seq) && a.seq! >= 0 ? a.seq! : null;
  const anchor =
    a && typeof a.kind === "string" && a.kind && typeof a.hash === "string"
      ? {
          seq: legacySeq,
          kind: a.kind.slice(0, 40),
          hash: a.hash.slice(0, 64),
          // 旁注行展示位置线索（可空）：只在真有内容时存，空串不占列。
          blockHint: typeof a.hint === "string" && a.hint ? a.hint.slice(0, 200) : null,
          // 引文锚点 v2（双写；旧列保留，解析时降级）。
          anchorQuote: typeof a.quote === "string" && a.quote ? a.quote.slice(0, 120) : null,
          anchorPrefix: typeof a.prefix === "string" && a.prefix ? a.prefix.slice(0, 80) : null,
          anchorSuffix: typeof a.suffix === "string" && a.suffix ? a.suffix.slice(0, 80) : null,
          // 选区锚点 v3：两个偏移必须成对并且 start ≤ end，半截偏移没有意义。
          anchorStart:
            Number.isInteger(a.start) && Number.isInteger(a.end) && a.start! >= 0 && a.end! >= a.start!
              ? a.start!
              : null,
          anchorEnd:
            Number.isInteger(a.start) && Number.isInteger(a.end) && a.start! >= 0 && a.end! >= a.start!
              ? a.end!
              : null,
        }
      : null;

  // 回复：父评论必须属于同一篇文档（防跨文档串线程）；不存在按 400 处理。
  let parentId: string | null = null;
  let parentAuthorId: string | null = null;
  if (typeof body?.parentId === "string" && body.parentId) {
    const parent = await prisma.documentComment.findFirst({
      where: { id: body.parentId, documentId: id },
      select: { id: true, authorId: true },
    });
    if (!parent) return jsonError("父评论不存在");
    parentId = parent.id;
    parentAuthorId = parent.authorId;
  }

  const mentioned = Array.isArray(body?.mentions)
    ? [
        ...new Set(
          body!.mentions.filter(
            (m): m is string => typeof m === "string" && m !== "" && m !== user.id,
          ),
        ),
      ].slice(0, 20)
    : [];

  const comment = await prisma.documentComment.create({
    data: {
      documentId: id,
      blockSeq: anchor?.seq ?? null,
      blockKind: anchor?.kind ?? null,
      blockHash: anchor?.hash ?? null,
      blockHint: anchor?.blockHint ?? null,
      anchorQuote: anchor?.anchorQuote ?? null,
      anchorPrefix: anchor?.anchorPrefix ?? null,
      anchorSuffix: anchor?.anchorSuffix ?? null,
      anchorStart: anchor?.anchorStart ?? null,
      anchorEnd: anchor?.anchorEnd ?? null,
      parentId,
      authorId: user.id,
      body: text,
      mentions: JSON.stringify(mentioned),
    },
  });

  // 活动流（§5.2 写入点）：owner 收 comment 通知，被 @ 的人收 mention；
  // 同一 target 只发一条（mention 优先）。owner ≠ actor 才有得发。
  const excerpt = text.slice(0, 80);
  const targets = new Set<string>(mentioned);
  if (doc.ownerId !== user.id) targets.add(doc.ownerId);
  // 回复也是"有人接话了"：父评论作者收一条（actor 自己不重复发）。
  if (parentAuthorId && parentAuthorId !== user.id) targets.add(parentAuthorId);
  await notifyActivities(
    [...targets].map((targetId) => ({
      type: targetId === doc.ownerId && !mentioned.includes(targetId) ? ("comment" as const) : ("mention" as const),
      documentId: id,
      actorId: user.id,
      targetId,
      payload: { excerpt, blockSeq: anchor?.seq ?? null, commentId: comment.id },
    })),
  );

  return Response.json({ comment: { id: comment.id } }, { status: 201 });
});
