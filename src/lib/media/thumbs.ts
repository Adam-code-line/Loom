import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import sharp from "sharp";

import { attachmentPath, thumbRoot } from "@/lib/documents/attachments";
import type { ImageThumbWidth } from "@/lib/media/gallery-shared";
import { logEvent } from "@/lib/observability";

/**
 * 图片缩略图按需生成（图片画廊 P0，方案 §5.2；档位见 `lib/media/gallery-shared`）。
 *
 * 为什么必须有：附件上限 10MB，原图直接进瀑布流会拖死首屏；缩略图是画廊
 * 能不能用的前提。**不阻塞上传、不批量回填**——首次请求 `?w=` 时才生成。
 *
 * 边界：
 *   - 只落 `data/uploads/thumbs/<storageKey>.<宽度>.webp`（派生数据，可随时重建）；
 *   - 生成失败一律返回 null，路由回退原图，不阻断浏览；
 *   - 失败是静默路径，必须留痕（`gallery.thumb` 事件，AGENTS §5.9）；
 *   - **同一档位的并发请求共享一次生成**：卡片同时首屏时不会跑多遍 `sharp`。
 */

/** 单张缩略图的目标宽度（不做高度约束：按原比例缩放，供瀑布流占位）。 */
export function thumbPath(storageKey: string, width: ImageThumbWidth): string {
  return path.join(thumbRoot(), `${storageKey}.${width}.webp`);
}

/** 在途生成任务：`<storageKey>:<宽度>` → 同一次转码结果（失败后即移除，可重试）。 */
const inflight = new Map<string, Promise<Buffer | null>>();

/**
 * 取缩略图：命中缓存 → 直接返回；未命中 → 用 sharp 生成并落盘。
 * 返回 null 表示生成失败（调用方回退原图）。
 */
export async function loadThumbnail(
  storageKey: string,
  width: ImageThumbWidth,
): Promise<Buffer | null> {
  const target = thumbPath(storageKey, width);
  try {
    return await readFile(target);
  } catch {
    // 未生成过：继续走生成路径（不是错误）。
  }

  const key = `${storageKey}:${width}`;
  const running = inflight.get(key);
  if (running) return running;

  const task = generateThumbnail(storageKey, width, target).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}

async function generateThumbnail(
  storageKey: string,
  width: ImageThumbWidth,
  target: string,
): Promise<Buffer | null> {
  try {
    const original = await readFile(attachmentPath(storageKey));
    const bytes = await sharp(original)
      // 手机竖拍的 EXIF 旋转要先摆正，否则缩略图是横的。
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer();
    await mkdir(thumbRoot(), { recursive: true });
    await writeFile(target, bytes);
    logEvent("gallery.thumb", { result: "miss", width });
    return bytes;
  } catch (error) {
    logEvent("gallery.thumb", {
      result: "fail",
      width,
      // 只记错误类型，不记文件名与图片内容（可观测性规矩）。
      reason: error instanceof Error ? error.name : "unknown",
    });
    return null;
  }
}
