import type { GalleryItem } from "@/lib/media/gallery-shared";

/**
 * 图片画廊的客户端取数（对话右栏「图片」Tab 用）。
 *
 * 与 documents.ts 同一条规矩：本模块不能 import prisma / 读模型，
 * 只能走 HTTP；权限过滤全在 `/api/gallery` 的服务端读模型里。
 */

export type GalleryInboxScope = "all" | "formal";
export type GallerySourceFilter = "clip" | "upload";

export interface GalleryQueryParams {
  q?: string;
  inbox?: GalleryInboxScope;
  source?: GallerySourceFilter;
  /** 上一页返回的 nextCursor；首屏不传。 */
  cursor?: string | null;
  take?: number;
  sort?: "recent" | "oldest";
  /** 缩略图档位：右栏 320，画廊 480。 */
  thumbWidth?: 320 | 480;
}

export interface GalleryQueryResult {
  images: GalleryItem[];
  total: number;
  nextCursor: string | null;
}

/** 列表缓存粒度 = 搜索词 × 草稿口径 × 来源 × 缩略图档位。 */
export function galleryKey(
  params: Pick<GalleryQueryParams, "q" | "inbox" | "source" | "thumbWidth"> = {},
): readonly ["gallery-image", string, string, string, number] {
  return [
    "gallery-image",
    params.q?.trim() ?? "",
    params.inbox ?? "all",
    params.source ?? "",
    params.thumbWidth ?? 480,
  ] as const;
}

/** 一页图片（不带游标 = 首屏）。 */
export async function fetchGalleryImages(
  params: GalleryQueryParams,
  signal?: AbortSignal,
): Promise<GalleryQueryResult> {
  const search = new URLSearchParams();
  const keyword = params.q?.trim();
  if (keyword) search.set("q", keyword);
  if (params.inbox === "formal") search.set("inbox", "formal");
  if (params.source) search.set("source", params.source);
  if (params.cursor) search.set("cursor", params.cursor);
  if (params.take) search.set("take", String(params.take));
  if (params.sort === "oldest") search.set("sort", "oldest");
  if (params.thumbWidth) search.set("w", String(params.thumbWidth));

  const suffix = search.toString();
  const res = await fetch(`/api/gallery${suffix ? `?${suffix}` : ""}`, { signal });
  if (!res.ok) {
    throw new Error("图片列表加载失败");
  }
  const data = (await res.json()) as Partial<GalleryQueryResult>;
  return {
    images: data.images ?? [],
    total: data.total ?? 0,
    nextCursor: data.nextCursor ?? null,
  };
}
