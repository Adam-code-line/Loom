/**
 * 消息图片的上下文策略（docs/02-3D与世界块/画板方案.md §4.2）。
 *
 * 职责（全部纯函数，可被 verify 直接测）：
 *   1. 入参清洗：单图 / 单条消息的体积与数量上限；
 *   2. 上下文收敛：只让最近 N 条消息携带图片，更早的替换成占位文本——
 *      图片随历史全量重发会线性累积（base64 很大），旧图对当前轮几乎没增量价值；
 *   3. 视觉能力闸门：模型声明不支持视觉时，图片整体替换成占位文本，
 *      让"画板/贴图"对无视觉模型也不至于悄悄丢内容。
 *
 * 策略发生在 /api/chat 组装请求之前；存储层（Message.attachments）永远保存
 * 完整图片，不受这里的收敛影响——收敛只影响"发给模型的那一份"。
 */
import type { ChatMessage, MessageImage } from "@/lib/extensions/types";

/** 最近多少条消息内的图片随请求携带（评审定案：6）。 */
export const IMAGE_KEEP_LAST_MESSAGES = 6;

/** 单张图片的体积上限（评审定案：2MB，按 base64 解码后的字节算）。 */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** 单条消息最多几张图（贴图场景多图合理，但要有界）。 */
export const MAX_IMAGES_PER_MESSAGE = 4;

/** base64 data URL → 解码后的字节数（base64 每 4 字符 3 字节，扣掉 data: 前缀）。 */
export function estimateImageBytes(dataUrl: string): number {
  const base64 = dataUrl.split(",")[1] ?? "";
  return Math.floor((base64.length * 3) / 4);
}

/**
 * 清洗一条消息的图片：超过数量/体积上限的丢弃。
 * 返回留下来的图片与被丢的张数（供观测/占位文案使用）。
 */
export function sanitizeImages(images: MessageImage[] | undefined): {
  images: MessageImage[];
  dropped: number;
} {
  if (!images || images.length === 0) return { images: [], dropped: 0 };
  const kept = images
    .filter((img) => typeof img?.dataUrl === "string" && img.dataUrl.startsWith("data:"))
    .slice(0, MAX_IMAGES_PER_MESSAGE)
    .filter((img) => estimateImageBytes(img.dataUrl) <= MAX_IMAGE_BYTES);
  return { images: kept, dropped: images.length - kept.length };
}

/**
 * 组装请求前的图片上下文收敛。
 *
 * - `supportsVision === false`：所有图片替换为占位文本（模型看不了，别让它装看见）；
 * - 超出「最近 keepLast 条」窗口的图片替换为占位文本；
 * - 超限被清洗掉的图片补一句占位说明。
 *
 * 修改只发生在返回值上（messages 不可变），占位文本追加在原 content 尾部，
 * 不改写用户原文——存储层与 UI 展示仍是原文。
 */
export function applyImageContext(
  messages: ChatMessage[],
  options: { supportsVision: boolean; keepLast?: number },
): ChatMessage[] {
  const keepLast = options.keepLast ?? IMAGE_KEEP_LAST_MESSAGES;
  const windowStart = Math.max(0, messages.length - keepLast);

  return messages.map((message, index) => {
    if (!message.images || message.images.length === 0) return message;

    const { images, dropped } = sanitizeImages(message.images);
    const notes: string[] = [];
    if (dropped > 0) {
      notes.push(`[另有 ${dropped} 张图片因超出体积/数量上限未发送]`);
    }
    if (!options.supportsVision) {
      // 有描述就带上：模型看不了图，至少能读到"这张图是什么"。
      const captions = images
        .map((image) => image.caption?.trim())
        .filter((caption): caption is string => Boolean(caption));
      const captionNote = captions.length > 0 ? `；图片说明：${captions.join("；")}` : "";
      notes.push(
        `[用户随这条消息附了 ${images.length} 张图片（草图/截图），当前模型不支持图像输入，图片内容未提供${captionNote}]`,
      );
    } else if (index < windowStart) {
      notes.push(
        `[这条消息原本附有 ${images.length} 张图片，因超出近期图片携带范围未随本次请求发送]`,
      );
    }

    if (notes.length === 0) return message;
    const content = notes.length > 0 ? `${message.content}\n${notes.join("\n")}` : message.content;
    const keepImages = options.supportsVision && index >= windowStart && dropped < images.length;
    return {
      ...message,
      content,
      images: keepImages ? images : undefined,
    };
  });
}
