import Link from "next/link";
import { Images, Star } from "lucide-react";

import { CategoryMark } from "@/components/wiki/CategoryMark";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import { formatRelativeTime } from "@/lib/format";
import { categoryAccentVar } from "@/lib/wiki/style";
import type { TopicCard } from "@/lib/wiki/topics";

/**
 * 主题瓦片墙（方案 §4.2）：`auto-fill minmax(220px,1fr)` 自适应列数，
 * 瓦片 128px 高，摘要最多 2 行；分类只体现为左侧色条 + 分类图标。
 */
export function TopicWall({
  topics,
  title,
  hint,
}: {
  topics: TopicCard[];
  title: string;
  hint?: string;
}) {
  if (topics.length === 0) return null;
  return (
    <section>
      <div>
        <h2 className="text-sm font-semibold tracking-tight text-foreground">{title}</h2>
        {hint ? <p className="mt-0.5 text-2xs text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="mt-2.5 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2.5">
        {topics.map((card, index) => (
          <div
            key={card.id}
            className="rise-in"
            style={{ animationDelay: `${Math.min(index, 8) * 16}ms` }}
          >
            <TopicTile card={card} />
          </div>
        ))}
      </div>
    </section>
  );
}

function TopicTile({ card }: { card: TopicCard }) {
  const galleryHref = `/docs/gallery?topic=${encodeURIComponent(card.id)}&inbox=formal`;
  return (
    <article className="group relative flex h-full min-h-32 flex-col overflow-hidden rounded-xl border border-foreground/10 bg-card p-3.5 pl-4 shadow-panel transition duration-quick ease-weave hover:-translate-y-0.5 hover:border-brand/35 hover:shadow-panel-lg focus-within:border-brand/35 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-2.5 left-0 w-0.5 rounded-full opacity-80"
        style={{ background: `hsl(var(${categoryAccentVar(card.categoryKey)}))` }}
      />
      <div className="flex min-h-0 flex-1 items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-start gap-2">
            <CategoryMark
              categoryKey={card.categoryKey}
              categoryName={card.categoryName}
              className="size-5 rounded"
            />
            <h3 className="line-clamp-2 min-w-0 flex-1 text-sm font-semibold leading-snug text-foreground">
              {card.title}
            </h3>
            {card.pinned ? (
              <Star className="mt-0.5 size-3.5 shrink-0 fill-brand/20 text-brand" aria-label="置顶" />
            ) : null}
          </div>
          <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
            {card.lead}
          </p>
          <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-2 text-3xs text-muted-foreground">
            <span>{card.sourceCount} 篇来源</span>
            {card.imageCount > 0 ? (
              <>
                <span aria-hidden>·</span>
                <Link
                  href={galleryHref}
                  className="relative z-10 inline-flex items-center gap-0.5 rounded transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={`浏览《${card.title}》的 ${card.imageCount} 张图片`}
                >
                  <Images className="size-3" aria-hidden />
                  {card.imageCount} 图
                </Link>
              </>
            ) : null}
            <span aria-hidden>·</span>
            <span>{formatRelativeTime(card.updatedAt)}</span>
            <StatusDot status={card.status} className="ml-auto" />
          </div>
        </div>
        {card.imageCover ? (
          // 封面只是入口：点击进画廊（不打断卡片本体的"打开主题页"）。
          <Link
            href={galleryHref}
            aria-label={`浏览《${card.title}》的图片`}
            className="relative z-10 mt-0.5 size-16 shrink-0 overflow-hidden rounded-lg border border-foreground/10 bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={card.imageCover.thumbUrl}
              alt=""
              loading="lazy"
              decoding="async"
              className="size-full object-cover transition duration-quick ease-weave group-hover:scale-[1.03] motion-reduce:transition-none"
            />
          </Link>
        ) : null}
      </div>
      <Link
        href={`/docs/${card.id}`}
        aria-label={card.title}
        className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
    </article>
  );
}
