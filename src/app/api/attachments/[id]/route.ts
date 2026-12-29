import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { sessionUser } from "@/lib/session";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { readAttachment } from "@/lib/documents/attachments";
import { buildAttachmentEtag, matchesIfNoneMatch } from "@/lib/media/attachment-etag";
import { parseThumbWidth } from "@/lib/media/gallery-shared";
import { loadThumbnail } from "@/lib/media/thumbs";

/**
 * GET /api/attachments/[id][?w=320|480|960]
 *
 * 附件读取（D3）。文件在 `data/uploads/`，不挂 public，所以这里是唯一出口：
 *
 *   - owner 自己 → 放行；
 *   - 附件挂在某篇文档上 → 用与正文相同的可见性谓词（view 及以上）判断；
 *   - 文档已发布（shareId 非空）→ 允许匿名读取（公开分享页的图片要能显示）；
 *   - 其余一律 404（项目口径：无权 = 不存在）。
 *
 * `?w=` 是缩略图档位：命中 / 按需生成 WebP（lib/media/thumbs），
 * 生成失败回退原图——**不新增第二个鉴权出口**，权限逻辑只有上面这一份。
 *
 * 缓存用 private：同一 URL 的可见性可能随撤共享变化，不做共享缓存。
 * 补了弱 ETag + `If-None-Match`（304），`max-age` 过期后的重验证不再整包重下；
 * 回退原图时 ETag 同步切到 `orig` 形态，避免同一 URL 两种字节的校验错配。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const { id } = await ctx.params;

  const attachment = await prisma.documentAttachment.findUnique({
    where: { id },
    include: { document: { select: { id: true, shareId: true } } },
  });
  if (!attachment) return jsonError("附件不存在", 404);

  const user = await sessionUser();
  let allowed = false;

  if (user && user.id === attachment.ownerId) {
    allowed = true;
  } else if (user && attachment.documentId) {
    const vis = await loadVisibility(user.id);
    const visible = await prisma.document.findFirst({
      where: { id: attachment.documentId, ...docVisibleWhere(vis) },
      select: { id: true },
    });
    allowed = Boolean(visible);
  }
  // 已发布分享：匿名读者也要能看到正文里的图（快照冻结了同一路径）。
  if (!allowed && attachment.document?.shareId) allowed = true;
  if (!allowed) return jsonError("附件不存在", 404);

  const width = parseThumbWidth(new URL(req.url).searchParams.get("w"));
  let body: Buffer | null = null;
  let contentType = attachment.mime;
  let cacheControl = "private, max-age=3600";
  /** 实际发出的档位：null = 原图（含缩略图失败回退）。 */
  let servedWidth: number | null = null;

  if (width && attachment.mime.startsWith("image/")) {
    body = await loadThumbnail(attachment.storageKey, width);
    if (body) {
      contentType = "image/webp";
      // 缩略图内容稳定（由原件派生），可以比原图缓存更久；仍是 private。
      cacheControl = "private, max-age=86400";
      servedWidth = width;
    }
  }

  if (!body) {
    try {
      body = await readAttachment(attachment.storageKey);
    } catch {
      // 元数据在、文件不在（手工清理/迁移遗漏）：404 比 500 更诚实。
      return jsonError("附件文件已丢失", 404);
    }
  }

  const etag = buildAttachmentEtag(attachment.storageKey, servedWidth);
  if (matchesIfNoneMatch(req.headers.get("if-none-match"), etag)) {
    return new Response(null, {
      status: 304,
      headers: { ETag: etag, "Cache-Control": cacheControl },
    });
  }

  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(body.byteLength),
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(attachment.originalName)}`,
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
      ETag: etag,
    },
  });
});
