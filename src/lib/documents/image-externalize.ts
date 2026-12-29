import { prisma } from "@/lib/db";
import {
  attachmentUrl,
  removeAttachment,
  saveAttachment,
  validateImageUpload,
} from "@/lib/documents/attachments";
import { readImageSize } from "@/lib/media/image-meta";
import { logEvent } from "@/lib/observability";

/**
 * 定稿内联图外置化（P2，图片画廊方案 §5.5 / 十·P2）。
 *
 * 背景：对话定稿把用户贴图以 base64 内联进 `Document.content`（决策 #3
 * "文档自包含"）。这让单篇文档能到几 MB，也让这些图进不了图片画廊。
 *
 * 做法：**内容语义不变**——把 markdown 里的 data URL 换成
 * `/api/attachments/<id>`（同一个鉴权出口），同时把字节落成附件行
 * （带 owner 与 documentId，于是自动进画廊）。
 *
 * 三条边界：
 *   1. 单张失败只跳过那一张（保留原 data URL），不阻断定稿；
 *   2. 派生数据不用重算：blocks / searchText / 向量都先过 `stripInlineImages`，
 *      内外置前后的派生结果逐字相同；
 *   3. 历史版本（DocumentRevision）保留原样，不做回写。
 */

/** 只认定稿管线会产生的白名单位图（与 documents/images.ts 同口径）。 */
const INLINE_IMAGE_MD_RE =
  /!\[([^\]]*)\]\((data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+)\)/g;

export interface ExternalizeResult {
  content: string;
  saved: number;
  failed: number;
}

/** 正文里是否还包含内联图（便宜的前置判断，避免每篇文档都跑正则）。 */
export function hasInlineImages(content: string): boolean {
  return content.includes("data:image/");
}

/** 正文里出现的站内附件 URL（去重后给归属 / 冻结用）。 */
const ATTACHMENT_URL_RE = /\/api\/attachments\/([A-Za-z0-9_-]+)/g;

/** 提取正文引用的附件 id（去重）。纯函数，供归属与分享冻结共用。 */
export function listInlineAttachmentIds(content: string): string[] {
  return [...new Set([...content.matchAll(ATTACHMENT_URL_RE)].map((match) => match[1]))];
}

/**
 * 把正文里引用的站内附件归属到本文档（P1 消息图片外置后的收尾）。
 *
 * 只认 `documentId` 仍为空的附件：已经挂在别的文档上的图不抢归属
 * （同一张图跨文档引用不复制文件，首个写入者拥有）。
 * 返回实际关联的行数；失败不阻断定稿——图仍可读，只是暂不进画廊。
 */
export async function claimInlineAttachments(
  content: string,
  ctx: { ownerId: string; documentId: string },
): Promise<number> {
  const ids = listInlineAttachmentIds(content);
  if (ids.length === 0) return 0;
  const result = await prisma.documentAttachment.updateMany({
    where: { id: { in: ids }, ownerId: ctx.ownerId, documentId: null },
    data: { documentId: ctx.documentId },
  });
  return result.count;
}

/**
 * 分享引用冻结（P3）：发布快照时给正文引用的附件打 `frozenAt`。
 *
 * 已冻结的只留最早时间（重复发布不刷新时间）；**不做解冻**：
 * 撤下某张图不改变"它曾被分享过"这个事实，清理侧保守一点更安全。
 */
export async function freezeInlineAttachments(
  content: string,
  ctx: { ownerId: string },
): Promise<number> {
  const ids = listInlineAttachmentIds(content);
  if (ids.length === 0) return 0;
  const result = await prisma.documentAttachment.updateMany({
    where: { id: { in: ids }, ownerId: ctx.ownerId, frozenAt: null },
    data: { frozenAt: new Date() },
  });
  return result.count;
}

/**
 * 把正文中的内联图搬成附件，返回替换后的正文。
 * `documentId` 为空时附件仍是合法归属（owner 有、文档空），但画廊不会显示——
 * 定稿路径都应在文档行创建后调用。
 */
export async function externalizeInlineImages(
  content: string,
  ctx: { ownerId: string; documentId: string | null },
): Promise<ExternalizeResult> {
  if (!hasInlineImages(content)) return { content, saved: 0, failed: 0 };

  const matches = [...content.matchAll(INLINE_IMAGE_MD_RE)];
  if (matches.length === 0) return { content, saved: 0, failed: 0 };

  let next = content;
  let saved = 0;
  let failed = 0;

  for (const match of matches) {
    const [markdown, alt, dataUrl] = match;
    try {
      const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
      const bytes = Buffer.from(base64, "base64");
      const checked = validateImageUpload(bytes);
      if (!checked.ok) throw new Error(checked.error);

      const dims = await readImageSize(bytes);
      const { storageKey, sha256 } = await saveAttachment(bytes, checked.ext);
      let attachmentId: string;
      try {
        const row = await prisma.documentAttachment.create({
          data: {
            ownerId: ctx.ownerId,
            documentId: ctx.documentId,
            storageKey,
            originalName: `${alt.trim() || "附图"}.${checked.ext}`.slice(0, 200),
            mime: checked.mime,
            size: bytes.byteLength,
            width: dims?.width ?? null,
            height: dims?.height ?? null,
            sha256,
          },
          select: { id: true },
        });
        attachmentId = row.id;
      } catch (error) {
        // 行写失败要把刚落的文件清掉，避免无主半截文件。
        await removeAttachment(storageKey);
        throw error;
      }

      next = next.replace(markdown, `![${alt}](${attachmentUrl(attachmentId)})`);
      saved += 1;
    } catch {
      // 单张失败保留原 data URL：文档仍可读，只是这张没进画廊。
      failed += 1;
    }
  }

  logEvent("doc.images", { result: failed > 0 ? "partial" : "ok", saved, failed });
  return { content: next, saved, failed };
}
