import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import {
  MAX_UPLOAD_BYTES,
  removeAttachment,
  saveAttachment,
  validateImageUpload,
} from "@/lib/documents/attachments";
import { readImageSize } from "@/lib/media/image-meta";

/**
 * POST /api/uploads
 *
 * 文档图片上传（D3）。单一入口：粘贴、拖拽、插入三条路径都走这里。
 *
 * 权限：必须登录；带了 docId 时，要求当前用户在**这篇文档上至少有 edit**
 * （与正文保存同一条可见性谓词）。不带 docId 的图片只有 owner 能读——
 * 它可能是"刚插入、文档还没保存"的过渡态。
 *
 * 返回相对 URL `/api/attachments/<id>`，markdown 里存的就是它；读取时
 * 再由附件路由做一次权限校验（私有存储 + 鉴权路由，不是 public 直链）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return jsonError("上传内容不是合法的表单", 400);
  }

  const file = form.get("file");
  if (!(file instanceof File)) return jsonError("缺少文件字段 file", 422);
  if (file.size > MAX_UPLOAD_BYTES) {
    return jsonError(`图片不能超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB`, 413);
  }

  // docId 可选：有就必须是当前用户可编辑的文档（否则等于往别人文档里塞附件）。
  const rawDocId = form.get("docId");
  const docId = typeof rawDocId === "string" && rawDocId.trim() ? rawDocId.trim() : null;
  if (docId) {
    const vis = await loadVisibility(user.id);
    const doc = await prisma.document.findFirst({
      where: { id: docId, ...docVisibleWhere(vis, "edit") },
      select: { id: true },
    });
    if (!doc) return jsonError("文档不存在或无编辑权限", 404);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const checked = validateImageUpload(bytes, file.size);
  if (!checked.ok) return jsonError(checked.error, 415);

  // 尺寸只用于画廊占位：解析失败留空，不阻断上传（见 lib/media/image-meta）。
  const size = await readImageSize(bytes);
  const { storageKey, sha256 } = await saveAttachment(bytes, checked.ext);
  try {
    const attachment = await prisma.documentAttachment.create({
      data: {
        ownerId: user.id,
        documentId: docId,
        storageKey,
        originalName: file.name.slice(0, 200) || "image",
        mime: checked.mime,
        size: bytes.byteLength,
        width: size?.width ?? null,
        height: size?.height ?? null,
        sha256,
      },
    });
    return Response.json({ id: attachment.id, url: `/api/attachments/${attachment.id}` }, { status: 201 });
  } catch (error) {
    // 元数据写失败 → 把已落盘的文件删掉，不留孤立。
    await removeAttachment(storageKey);
    throw error;
  }
});
