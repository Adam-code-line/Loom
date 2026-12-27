import sharp from "sharp";

import { prisma } from "@/lib/db";
import { readAttachment } from "@/lib/documents/attachments";
import { getProvider } from "@/lib/extensions";
import { ensureExtensions } from "@/lib/extensions/loader";
import { completeText, type ResolvedTextModel } from "@/lib/llm/oneshot";
import { logEvent } from "@/lib/observability";

/**
 * 图片描述（P2，图片画廊方案 §5.5）。
 *
 * 三条治理规则（与文档标签同一套思路）：
 *   1. **人改即冻结**：`captionEdited` 为真后不再自动生成；
 *   2. **拒绝不再生成**：`captionRejected` 为真（同时清空 caption）；
 *   3. **AI 永不覆盖已有描述**：写入用条件更新（caption 为空 + 未锁定）。
 *
 * 模型选择照重排的口径：**必须显式配 `IMAGE_CAPTION_MODEL=provider/model`**，
 * 且该模型要在目录里声明 `supportsVision`；没配 / 不支持就跳过（不打默认模型），
 * 避免把图片发给纯文本模型烧钱又瞎编。`LOOM_IMAGE_CAPTION=0` 整体关闭。
 */

/** 描述长度上限（一句话；卡片两行放得下）。 */
export const CAPTION_MAX_CHARS = 120;

const CAPTION_PROMPT =
  "用一句中文（不超过 40 字）描述这张图片的主要内容，便于日后检索。" +
  "只写图中能看到的事实，不要推测背景；如果图里有清晰的文字或图表主题，点明它。只输出这一句话。";

export type CaptionSkipReason =
  | "disabled"
  | "no_model"
  | "not_image"
  | "missing_file"
  | "locked"
  | "empty_output"
  | "failed";

export type CaptionResult =
  | { ok: true; caption: string }
  | { ok: false; reason: CaptionSkipReason };

/** 全局开关：默认开启，`LOOM_IMAGE_CAPTION=0` 关闭。 */
export function captionEnabled(): boolean {
  return process.env.LOOM_IMAGE_CAPTION !== "0";
}

/** 描述文本归一：取首个非空行、去引号 / 前缀、压空白、限长。 */
export function normalizeCaption(raw: string): string {
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return "";
  const cleaned = firstLine
    .replace(/^(图片描述|描述|caption)\s*[:：]\s*/i, "")
    .replace(/^["'“”「」]+|["'“”「」]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > CAPTION_MAX_CHARS ? `${cleaned.slice(0, CAPTION_MAX_CHARS - 1)}…` : cleaned;
}

/** 视觉模型：显式配置 + supportsVision 双闸，任一不满足返回 null。 */
async function resolveCaptionModel(): Promise<ResolvedTextModel | null> {
  // Route Handler 与 instrumentation 不共享模块实例：读 Registry 前必须自行引导。
  ensureExtensions();
  const explicit = process.env.IMAGE_CAPTION_MODEL?.trim();
  if (!explicit) return null;
  const [providerId, ...rest] = explicit.split("/");
  const model = rest.join("/");
  const provider = providerId && model ? getProvider(providerId) : undefined;
  if (!provider || !provider.isConfigured?.()) return null;
  try {
    const models = await provider.listModels();
    const info = models.find((item) => item.id === model);
    if (!info?.supportsVision) return null;
  } catch {
    return null;
  }
  return { providerId, model };
}

/** 附件原图 → 视觉调用的小图（长边 1024、JPEG 80）：10MB 原图不能直接进请求体。 */
async function prepareVisionImage(bytes: Buffer): Promise<string> {
  const resized = await sharp(bytes)
    .rotate()
    .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
  return `data:image/jpeg;base64,${resized.toString("base64")}`;
}

/**
 * 为一张附件生成描述并落库（不覆盖人工内容）。
 * 失败 / 跳过都返回原因，由调用方决定是否提示；绝不抛错到路由外层。
 */
export async function generateAttachmentCaption(attachmentId: string): Promise<CaptionResult> {
  if (!captionEnabled()) {
    logEvent("gallery.caption", { result: "skip", reason: "disabled" });
    return { ok: false, reason: "disabled" };
  }

  const row = await prisma.documentAttachment.findUnique({
    where: { id: attachmentId },
    select: {
      id: true,
      storageKey: true,
      mime: true,
      caption: true,
      captionEdited: true,
      captionRejected: true,
    },
  });
  if (!row) return { ok: false, reason: "failed" };
  if (!row.mime.startsWith("image/")) return { ok: false, reason: "not_image" };
  if (row.captionEdited || row.captionRejected) return { ok: false, reason: "locked" };

  const model = await resolveCaptionModel();
  if (!model) {
    // 没配模型是设计行为：跳过而不是拿默认文本模型硬跑（同检索重排）。
    logEvent("gallery.caption", { result: "skip", reason: "no_model" });
    return { ok: false, reason: "no_model" };
  }

  let bytes: Buffer;
  try {
    bytes = await readAttachment(row.storageKey);
  } catch {
    logEvent("gallery.caption", { result: "skip", reason: "missing_file" });
    return { ok: false, reason: "missing_file" };
  }

  try {
    const dataUrl = await prepareVisionImage(bytes);
    const text = await completeText(
      model,
      [
        { role: "system", content: "你是知识库的图片标注助手，输出一句可检索的中文描述。" },
        { role: "user", content: CAPTION_PROMPT, images: [{ mimeType: "image/jpeg", dataUrl }] },
      ],
      // 思考型模型（DeepSeek V4 系列默认开思考）的思维链也吃输出预算：
      // 预算太小会"想完没答"，表现为 empty_output。给足空间再截断。
      { temperature: 0.2, maxTokens: 1500, timeoutMs: 60_000 },
    );
    const caption = normalizeCaption(text);
    if (!caption) {
      logEvent("gallery.caption", { result: "fail", reason: "empty_output" });
      return { ok: false, reason: "empty_output" };
    }

    // 条件更新：生成期间被别人手改 / 拒绝就不覆盖（AI 永不改人写的内容）。
    const updated = await prisma.documentAttachment.updateMany({
      where: { id: attachmentId, caption: null, captionEdited: false, captionRejected: false },
      data: { caption },
    });
    if (updated.count === 0) {
      logEvent("gallery.caption", { result: "skip", reason: "locked" });
      return { ok: false, reason: "locked" };
    }
    logEvent("gallery.caption", { result: "ok" });
    return { ok: true, caption };
  } catch (error) {
    logEvent("gallery.caption", {
      result: "fail",
      // 只记错误类型，不记图片内容与文件名（可观测性规矩）。
      reason: error instanceof Error ? error.name : "unknown",
    });
    return { ok: false, reason: "failed" };
  }
}
