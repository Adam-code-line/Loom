import type { WikiIndexPathCrumb } from "@/lib/wiki/index-nav";

/**
 * 图片读取的共享口径（客户端可安全 import：无 prisma、无 node 内置模块）。
 *
 * 单一来源清单：
 *   - 缩略图宽度档位（附件路由 `?w=` 只认这几个值，生成侧同源）；
 *   - 图片 / 缩略图 URL 拼法，以及正文渲染层的档位改写；
 *   - 卡片与详情共用的 `GalleryItem` 形状；
 *   - 游标编解码（`(createdAt, id)` keyset）。
 *
 * 读模型在 `lib/media/gallery.ts`（服务端），生成在 `lib/media/thumbs.ts`；
 * 页面与右栏只消费本文件 + 查询模块，不自己拼 URL 或游标。
 */

/** 缩略图宽度档位：右栏 320、知识区瀑布流 480、正文 960。 */
export const IMAGE_THUMB_WIDTHS = [320, 480, 960] as const;
export type ImageThumbWidth = (typeof IMAGE_THUMB_WIDTHS)[number];
export const DEFAULT_IMAGE_THUMB_WIDTH: ImageThumbWidth = 480;
/** 正文只读面 / 分享页的档位：覆盖 48rem 正文在 1.25x 屏的清晰度。 */
export const BODY_IMAGE_THUMB_WIDTH: ImageThumbWidth = 960;

/** 规范化 `?w=`：非法值返回 null（调用方保留原图，不报错）。 */
export function parseThumbWidth(raw: string | null | undefined): ImageThumbWidth | null {
  if (!raw) return null;
  const value = Number.parseInt(raw, 10);
  return (IMAGE_THUMB_WIDTHS as readonly number[]).includes(value)
    ? (value as ImageThumbWidth)
    : null;
}

export function galleryImageUrl(attachmentId: string): string {
  return `/api/attachments/${attachmentId}`;
}

export function galleryThumbUrl(
  attachmentId: string,
  width: ImageThumbWidth = DEFAULT_IMAGE_THUMB_WIDTH,
): string {
  return `/api/attachments/${attachmentId}?w=${width}`;
}

/** 站内附件 URL（无 query）的严格形态：正文渲染只认这一种，外链与已带参数的都不动。 */
const ATTACHMENT_URL_RE = /^\/api\/attachments\/[A-Za-z0-9_-]+$/;

/**
 * 正文渲染档位改写（文档只读面 / 分享页 / 对话共用）。
 *
 * **只改渲染，不改原文**：`Document.content` 与 `DocSnapshot.content` 里始终是
 * 无参数的附件 URL；编辑面（BlockNote）不走这里，避免参数回流正文。
 */
export function withBodyThumbWidth(url: string): string {
  if (!ATTACHMENT_URL_RE.test(url)) return url;
  return `${url}?w=${BODY_IMAGE_THUMB_WIDTH}`;
}

/** 一张图的卡片 + 详情字段（来源文档与索引路径随条目带出，页面不再二次查库）。 */
export interface GalleryItem {
  attachmentId: string;
  imageUrl: string;
  thumbUrl: string;
  mime: string;
  size: number;
  /** 像素宽高：瀑布流按真实比例占位；存量 / 取不到时为 null。 */
  width: number | null;
  height: number | null;
  originalName: string;
  /** AI 一句话描述（P2）：卡片 / 详情主文案，也参与搜索。 */
  caption: string | null;
  /** 人工编辑过（= 冻结，不再自动生成）。 */
  captionEdited: boolean;
  /** 人工拒绝（= 清空且不再生成）。 */
  captionRejected: boolean;
  /** 加入时间（毫秒），排序与展示共用。 */
  createdAt: number;
  docId: string;
  docTitle: string;
  docKind: string;
  /** 草稿标记：画廊默认含草稿，卡片要打徽标（方案 §5.4）。 */
  inbox: boolean;
  /** 文档来源（clip / 空 = 上传或人工）；卡片角标用它区分剪藏图。 */
  sourceType: string | null;
  sourceUrl: string | null;
  /** 索引路径：只在详情 / hover 展示；右栏等轻量场景默认不加载（空数组）。 */
  indexPath: WikiIndexPathCrumb[];
}

/**
 * 卡片第二行的来源标签：剪藏图展示原文域名，其它图展示清洗后的文件名。
 * 与详情面板同口径（卡片不重复展示"来源文档"——标题已经在第一行）。
 */
export function gallerySourceLabel(
  sourceUrl: string | null,
  originalName: string,
): string {
  if (sourceUrl) {
    try {
      return new URL(sourceUrl).hostname.replace(/^www\./, "");
    } catch {
      // 非法 URL 落回文件名，不抛错。
    }
  }
  return cleanImageName(originalName);
}

/** 文件名可读化：去扩展名、下划线转空格、超长截断（卡片一行放得下）。 */
export function cleanImageName(name: string): string {
  const base = name.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_-]+/g, " ").trim();
  const text = base || name;
  return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

/** 图库概览（右栏未选中时）：总数 + 剪藏 / 上传占比。 */
export interface GalleryStats {
  total: number;
  clip: number;
  upload: number;
}

/** keyset 游标：`createdAt` 毫秒 + 附件 id（id 不含冒号，解析无歧义）。 */
export interface GalleryCursor {
  createdAt: number;
  id: string;
}

export function encodeGalleryCursor(cursor: GalleryCursor): string {
  return `${cursor.createdAt}:${cursor.id}`;
}

export function decodeGalleryCursor(raw: string | null | undefined): GalleryCursor | null {
  if (!raw) return null;
  const match = /^(\d+):(.+)$/.exec(raw);
  if (!match) return null;
  const createdAt = Number.parseInt(match[1], 10);
  if (!Number.isFinite(createdAt)) return null;
  return { createdAt, id: match[2] };
}
