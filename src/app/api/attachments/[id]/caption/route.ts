import { jsonError, route } from "@/lib/api";
import { prisma } from "@/lib/db";
import {
  generateAttachmentCaption,
  normalizeCaption,
  type CaptionSkipReason,
} from "@/lib/media/caption";
import { requireUser } from "@/lib/session";

/**
 * POST /api/attachments/[id]/caption —— 图片描述治理（P2）。
 *
 * 三个动作，全部 owner-only（描述是整理元数据，不是协作内容）：
 *   - `generate`：视觉模型生成一句描述（需显式配 IMAGE_CAPTION_MODEL）；
 *   - `save`：人工编辑（写 caption 并置 `captionEdited=true` → 冻结，不再自动生成）；
 *   - `reject`：拒绝（清空 caption 并置 `captionRejected=true` → 不再生成）。
 *
 * 为什么不是 PATCH：动的是"AI 派生元数据"而不是附件本体，动作语义显式化，
 * 也避免把 caption 混进上传接口。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const SKIP_MESSAGES: Record<CaptionSkipReason, string> = {
  disabled: "图片描述功能已关闭（LOOM_IMAGE_CAPTION=0）",
  no_model: "未配置视觉模型（IMAGE_CAPTION_MODEL）",
  not_image: "这个附件不是图片",
  missing_file: "图片文件已丢失",
  locked: "这张图的描述已锁定或已拒绝，不再自动生成",
  empty_output: "模型没有返回有效描述，请重试",
  failed: "生成失败，请稍后重试",
};

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  const attachment = await prisma.documentAttachment.findUnique({
    where: { id },
    select: { ownerId: true },
  });
  if (!attachment || attachment.ownerId !== user.id) return jsonError("附件不存在", 404);

  const body = (await req.json().catch(() => null)) as
    | { action?: unknown; caption?: unknown }
    | null;

  if (body?.action === "generate") {
    const result = await generateAttachmentCaption(id);
    if (!result.ok) {
      return jsonError(SKIP_MESSAGES[result.reason], result.reason === "no_model" ? 503 : 422);
    }
    return Response.json({ caption: result.caption, captionEdited: false, captionRejected: false });
  }

  if (body?.action === "save") {
    const caption = normalizeCaption(typeof body.caption === "string" ? body.caption : "");
    if (!caption) return jsonError("描述不能为空", 422);
    const updated = await prisma.documentAttachment.update({
      where: { id },
      data: { caption, captionEdited: true, captionRejected: false },
      select: { caption: true, captionEdited: true, captionRejected: true },
    });
    return Response.json(updated);
  }

  if (body?.action === "reject") {
    const updated = await prisma.documentAttachment.update({
      where: { id },
      data: { caption: null, captionEdited: false, captionRejected: true },
      select: { caption: true, captionEdited: true, captionRejected: true },
    });
    return Response.json(updated);
  }

  return jsonError("未知操作（只支持 generate / save / reject）", 422);
});
