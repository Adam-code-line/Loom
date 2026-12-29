import { prisma } from "@/lib/db";
import { readAttachment } from "@/lib/documents/attachments";
import type { MessageImage } from "@/lib/extensions/types";
import { logEvent } from "@/lib/observability";
import { normalizeMessageImages } from "@/lib/media/message-image";

/**
 * 消息图片的服务端解析：附件 id → dataUrl（图片存储与加载策略方案 §3.3）。
 *
 * 只在 `/api/chat` 组装请求前用一次：历史消息落库后只有附件引用，
 * 而 provider 组装 / 体积闸门 / 视觉闸门都以 dataUrl 为输入，所以在这里还原，
 * 让那批治理逻辑零改动。
 *
 * 边界：
 *   - 只认 ownerId 本人（越权按"解析不到"处理，不报错也不外泄存在性）；
 *   - 进程内 LRU（24 条 / 64MB）：一轮最多 6 条消息 × 4 张图，命中后不再读盘；
 *   - 解析失败只丢那一张并留痕，不阻断整轮回答。
 */

const CACHE_MAX_ENTRIES = 24;
const CACHE_MAX_BYTES = 64 * 1024 * 1024;

/** attachmentId → dataUrl（Map 插入序即 LRU 序：命中时重新插入到末尾）。 */
const cache = new Map<string, string>();
let cachedBytes = 0;

function remember(attachmentId: string, dataUrl: string): void {
  const size = dataUrl.length;
  const existing = cache.get(attachmentId);
  if (existing) {
    cachedBytes -= existing.length;
    cache.delete(attachmentId);
  }
  cache.set(attachmentId, dataUrl);
  cachedBytes += size;
  while (cache.size > CACHE_MAX_ENTRIES || cachedBytes > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    const dropped = cache.get(oldest);
    cache.delete(oldest);
    cachedBytes -= dropped?.length ?? 0;
  }
}

function hit(attachmentId: string): string | undefined {
  const value = cache.get(attachmentId);
  if (!value) return undefined;
  cache.delete(attachmentId);
  cache.set(attachmentId, value);
  return value;
}

/** 测试与脚本用：清空进程内缓存。 */
export function clearMessageImageCache(): void {
  cache.clear();
  cachedBytes = 0;
}

export interface ResolveResult {
  images: MessageImage[];
  /** 解析不到（已删 / 越权 / 文件丢失）的张数。 */
  dropped: number;
}

/** 解析一组图片：附件引用还原成 dataUrl，历史 dataUrl 原样保留。 */
export async function resolveMessageImages(
  images: MessageImage[] | undefined,
  ownerId: string,
): Promise<ResolveResult> {
  const list = normalizeMessageImages(images);
  if (list.length === 0) return { images: [], dropped: 0 };

  const pendingIds = [
    ...new Set(
      list.flatMap((image) =>
        image.attachmentId && !image.dataUrl && !hit(image.attachmentId)
          ? [image.attachmentId]
          : [],
      ),
    ),
  ];

  if (pendingIds.length > 0) {
    const rows = await prisma.documentAttachment.findMany({
      where: { id: { in: pendingIds }, ownerId },
      select: { id: true, storageKey: true, mime: true },
    });
    await Promise.all(
      rows.map(async (row) => {
        try {
          const bytes = await readAttachment(row.storageKey);
          remember(row.id, `data:${row.mime};base64,${bytes.toString("base64")}`);
        } catch {
          // 文件缺失：不缓存、不抛错，交给下面的丢弃分支计数。
        }
      }),
    );
  }

  const out: MessageImage[] = [];
  let dropped = 0;
  for (const image of list) {
    if (!image.attachmentId || image.dataUrl) {
      out.push(image);
      continue;
    }
    const dataUrl = hit(image.attachmentId);
    if (!dataUrl) {
      dropped += 1;
      continue;
    }
    out.push({ ...image, dataUrl });
  }

  if (dropped > 0) {
    logEvent("message.image.resolve", { result: "missing", dropped }, "warn");
  }
  return { images: out, dropped };
}

/** 批量解析一条消息列表（只动 user 消息，assistant 不带图）。 */
export async function resolveChatMessageImages<T extends { images?: MessageImage[] }>(
  messages: T[],
  ownerId: string,
): Promise<{ messages: T[]; dropped: number }> {
  let dropped = 0;
  const out: T[] = [];
  for (const message of messages) {
    if (!message.images || message.images.length === 0) {
      out.push(message);
      continue;
    }
    const resolved = await resolveMessageImages(message.images, ownerId);
    dropped += resolved.dropped;
    out.push({ ...message, images: resolved.images });
  }
  return { messages: out, dropped };
}
