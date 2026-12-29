import { estimateImageBytes } from "@/lib/media/message-image";
import { MAX_IMAGE_BYTES } from "./image-context";
import type { MessageImage } from "@/lib/extensions/types";

/**
 * 库内图片引入对话前的压缩（图片画廊方案 §7.2）。
 *
 * 为什么在浏览器端压缩：`/api/chat` 的图片通道有硬上限（单张 2MB、单条 4 张，
 * 见 image-context.ts），原图 10MB 直接塞进去会被服务端丢掉。压缩放客户端
 * 有两个好处：不新增服务端管线；用户能立刻看到"这张太大"的反馈。
 *
 * 规则：
 *   - 已在 2MB 内 → **原样透传**（保 GIF 动图与原始格式）；
 *   - 超限 → canvas 等比缩到长边 ≤2048 并转 JPEG（截图文字仍清晰），
 *     每次再缩 25%，最多 6 次；仍超限返回 null，由调用方给提示。
 */

/** 聊天图片的长边上限：再大对模型没有收益，只会被压缩/降采样。 */
export const CHAT_IMAGE_MAX_EDGE = 2048;

/** 等比缩放后的尺寸（纯函数，便于守卫与单测）。 */
export function fitWithin(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (!(longest > 0) || maxEdge <= 0 || longest <= maxEdge) {
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

interface DrawableSource {
  draw: CanvasImageSource;
  width: number;
  height: number;
  dispose: () => void;
}

function readBlobAsDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

/** 解码成可绘制源：优先 createImageBitmap，失败回退 `<img>`（Safari 老版本）。 */
async function loadDrawable(blob: Blob): Promise<DrawableSource | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        draw: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => bitmap.close(),
      };
    } catch {
      // 落到 <img> 路径。
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("decode_failed"));
      element.src = url;
    });
    return {
      draw: image,
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      dispose: () => URL.revokeObjectURL(url),
    };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

/**
 * Blob → MessageImage（必要时压缩到 `maxBytes` 内）。
 * 返回 null = 既超限又压不下来（调用方提示用户换图），不抛错。
 */
export async function compressBlobToImage(
  blob: Blob,
  maxBytes: number = MAX_IMAGE_BYTES,
): Promise<MessageImage | null> {
  const original = await readBlobAsDataUrl(blob);
  if (!original) return null;
  const mimeType = blob.type || "image/png";
  if (estimateImageBytes(original) <= maxBytes) return { mimeType, dataUrl: original };

  const source = await loadDrawable(blob);
  if (!source) return null;
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    let maxEdge = CHAT_IMAGE_MAX_EDGE;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const { width, height } = fitWithin(source.width, source.height, maxEdge);
      canvas.width = width;
      canvas.height = height;
      ctx.drawImage(source.draw, 0, 0, width, height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
      if (estimateImageBytes(dataUrl) <= maxBytes) {
        return { mimeType: "image/jpeg", dataUrl };
      }
      maxEdge = Math.max(320, Math.round(maxEdge * 0.75));
    }
    return null;
  } finally {
    source.dispose();
  }
}
