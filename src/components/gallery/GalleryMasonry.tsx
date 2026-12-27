"use client";

import { MasonryPhotoAlbum, type Photo } from "react-photo-album";
import "react-photo-album/masonry.css";

import { GalleryImage } from "@/components/gallery/GalleryImage";
import { gallerySourceLabel, type GalleryItem } from "@/lib/media/gallery-shared";
import { cn } from "@/lib/utils";

/**
 * 图片瀑布流（画廊页与对话右栏共用，小红书式信息流）。
 *
 * 两条设计约束：
 *   1. **不等高**：按真实宽高比排布（存量图没有尺寸时按 4:3 占位），
 *      列内自然错落，不裁成统一方块；
 *   2. **图下有信息**：标题（来源文档）+ 一行弱化来源（域名 / 文件名），
 *      草稿打角标——"这张图是什么、从哪来"在卡片上就能读完。
 *
 * DOM 顺序 = 数据顺序（时间序），键盘与读屏不会因为视觉分列而跳读。
 */

interface GalleryPhoto extends Photo {
  item: GalleryItem;
}

const FALLBACK_IMAGE_SIZE = { width: 480, height: 360 };

export function GalleryMasonry({
  items,
  selectedId,
  onSelect,
  compact = false,
}: {
  items: GalleryItem[];
  /** 选中态（画廊右栏详情联动；右栏 Tab 不需要）。 */
  selectedId?: string | null;
  onSelect: (item: GalleryItem) => void;
  /** 紧凑档：对话右栏 2 列（22rem 宽），信息只用 1 行标题 + 1 行来源。 */
  compact?: boolean;
}) {
  const photos: GalleryPhoto[] = items.map((item) => ({
    key: item.attachmentId,
    src: item.thumbUrl,
    width: item.width ?? FALLBACK_IMAGE_SIZE.width,
    height: item.height ?? FALLBACK_IMAGE_SIZE.height,
    alt: `${item.docTitle} · ${item.originalName}`,
    item,
  }));

  return (
    <MasonryPhotoAlbum<GalleryPhoto>
      photos={photos}
      columns={compact ? 2 : (width) => (width < 560 ? 2 : width < 960 ? 3 : 4)}
      spacing={compact ? 8 : 12}
      onClick={({ photo }) => onSelect(photo.item)}
      render={{
        // 加载占位 + 淡入（缩略图按需生成，首次请求要等转码）。
        // 相册库的 `img` 自带 `aspect-ratio`，容器高度由它撑——骨架尺寸天然与图一致。
        image: ({ src, alt, className, style, ...rest }, { photo }) => (
          <GalleryImage
            src={typeof src === "string" ? src : photo.src}
            alt={alt ?? `${photo.item.docTitle} · ${photo.item.originalName}`}
            imageClassName={className}
            imageStyle={style}
            imgProps={rest}
          />
        ),
        extras: (_, { photo }) => {
          const caption = photo.item.caption?.trim();
          return (
            <div className={cn("min-w-0 text-left", compact ? "px-1.5 pb-1.5 pt-1" : "px-2 pb-2 pt-1.5")}>
              <p
                className={cn(
                  "line-clamp-2 leading-snug text-foreground",
                  compact ? "text-2xs" : "text-xs",
                )}
                title={caption || photo.item.docTitle}
              >
                {/* P2：有描述时描述是主文案（"这张图是什么"），文档标题退到第二行。 */}
                {caption || photo.item.docTitle}
              </p>
              <p className="mt-0.5 flex items-center gap-1 text-3xs text-muted-foreground">
                {photo.item.inbox ? (
                  <span className="shrink-0 rounded border border-foreground/15 px-1 leading-4">
                    草稿
                  </span>
                ) : null}
                <span className="truncate" title={photo.item.originalName}>
                  {caption
                    ? photo.item.docTitle
                    : gallerySourceLabel(photo.item.sourceUrl, photo.item.originalName)}
                </span>
              </p>
            </div>
          );
        },
      }}
      componentsProps={{
        // 有 onClick 时库渲染的是 `<button class="react-photo-album--photo">`，
        // `wrapper` 的 props 不生效——卡片边框 / 选中环必须挂在 button 上。
        button: ({ photo }) => ({
          className: cn(
            "group block w-full cursor-pointer overflow-hidden bg-card text-left transition focus-visible:outline-none",
            compact ? "rounded-lg" : "rounded-xl",
            selectedId === photo.item.attachmentId
              ? "border border-primary/60 ring-1 ring-primary/30"
              : "border border-foreground/10 hover:border-foreground/25",
          ),
        }),
        image: {
          loading: "lazy",
          decoding: "async",
        },
      }}
    />
  );
}
