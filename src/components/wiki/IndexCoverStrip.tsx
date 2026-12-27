import Link from "next/link";
import { Images } from "lucide-react";

import type { GalleryItem } from "@/lib/media/gallery-shared";

/**
 * 索引页图片带（P3，图片画廊方案「索引页 / 主题页封面与图片数徽标」）。
 *
 * 设计口径：
 *  - 只展示**正式文档**图（页面传入的 scope 已限定 `inbox:false`），草稿图不进知识视图；
 *  - 4 张拼贴是"分区大概长什么样"的扫读入口，点任一张都进该分区的画廊（带 `inbox=formal`，
 *    与带上的总数一致）；不放占位图、不做自动轮播（§6.1）；
 *  - 数量来自独立 count（`loadGalleryStats`），不是拼贴张数。
 */
export function IndexCoverStrip({
  indexId,
  images,
  total,
}: {
  indexId: string;
  images: GalleryItem[];
  total: number;
}) {
  if (total === 0) return null;
  const href = `/docs/gallery?idx=${encodeURIComponent(indexId)}&inbox=formal`;
  const strip = images.slice(0, 4);

  return (
    <section aria-label="本分区图片" className="mb-4">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="text-2xs text-muted-foreground">分区图片</p>
        <Link
          href={href}
          className="inline-flex items-center gap-1 rounded text-2xs text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Images className="size-3" aria-hidden />
          {total} 张 · 打开画廊
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {strip.map((image) => (
          <Link
            key={image.attachmentId}
            href={`${href}&focus=${encodeURIComponent(image.attachmentId)}`}
            aria-label={image.caption?.trim() || image.docTitle}
            className="group relative aspect-[4/3] overflow-hidden rounded-lg border border-foreground/10 bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={image.thumbUrl}
              alt=""
              loading="lazy"
              decoding="async"
              className="size-full object-cover transition duration-quick ease-weave group-hover:scale-[1.03] motion-reduce:transition-none"
            />
            <span className="pointer-events-none absolute inset-x-1 bottom-1 truncate rounded bg-card/85 px-1 py-0.5 text-3xs text-foreground">
              {image.caption?.trim() || image.docTitle}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
