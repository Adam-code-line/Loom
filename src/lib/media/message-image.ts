import { isInlineImageDataUrl } from "@/lib/documents/images";
import type { MessageImage } from "@/lib/extensions/types";

/**
 * 消息图片的共享口径（图片存储与加载策略方案 §3.3）。
 *
 * 客户端可安全 import：无 prisma、无 node 内置模块。
 * 服务端解析（附件 id → dataUrl）在 `lib/media/message-image-resolve.ts`，
 * 落库外置在 `lib/media/message-image-store.ts` —— 这里只放"形状"与"渲染 URL"。
 */

/** base64 data URL → 解码后的字节数（base64 每 4 字符 3 字节，扣掉 data: 前缀）。 */
export function estimateImageBytes(dataUrl: string): number {
  const base64 = dataUrl.split(",")[1] ?? "";
  return Math.floor((base64.length * 3) / 4);
}

/** 归一：丢掉既无附件引用也无 dataUrl 的项；两者都有时以附件引用为准（不双份）。 */
export function normalizeMessageImages(raw: unknown): MessageImage[] {
  if (!Array.isArray(raw)) return [];
  const out: MessageImage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const attachmentId =
      typeof record.attachmentId === "string" && record.attachmentId
        ? record.attachmentId
        : undefined;
    const dataUrl =
      typeof record.dataUrl === "string" && isInlineImageDataUrl(record.dataUrl)
        ? record.dataUrl
        : undefined;
    if (!attachmentId && !dataUrl) continue;

    const image: MessageImage = {
      mimeType:
        typeof record.mimeType === "string" && record.mimeType
          ? record.mimeType
          : "image/png",
    };
    // 有附件引用时不再保留 base64：否则又回到"同一张图存两份"。
    if (attachmentId) image.attachmentId = attachmentId;
    else if (dataUrl) image.dataUrl = dataUrl;
    if (typeof record.caption === "string" && record.caption.trim()) {
      image.caption = record.caption;
    }
    if (typeof record.width === "number") image.width = record.width;
    if (typeof record.height === "number") image.height = record.height;
    out.push(image);
  }
  return out;
}

/** 渲染 / 打开原图用的 URL：附件引用走鉴权出口，历史数据回退 dataUrl。 */
export function messageImageSrc(image: MessageImage): string {
  if (image.attachmentId) return `/api/attachments/${image.attachmentId}`;
  return image.dataUrl ?? "";
}

/** 列表 key：附件引用稳定；dataUrl 取尾部 16 字符足够区分（不必把整段 base64 塞进 key）。 */
export function messageImageKey(image: MessageImage, index: number): string {
  return image.attachmentId ?? `${index}:${(image.dataUrl ?? "").slice(-16)}`;
}

/** 解码后字节估算：附件引用形态按 0 算（字节不在消息里，在磁盘）。 */
export function messageImageBytes(image: MessageImage): number {
  return image.dataUrl ? estimateImageBytes(image.dataUrl) : 0;
}
