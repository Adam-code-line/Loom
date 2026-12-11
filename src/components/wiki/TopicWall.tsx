import Link from "next/link";
import { Star } from "lucide-react";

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
  return (
    <article className="group relative flex h-full min-h-32 flex-col overflow-hidden rounded-xl border border-foreground/10 bg-card p-3.5 pl-4 shadow-panel transition duration-quick ease-weave hover:-translate-y-0.5 hover:border-brand/35 hover:shadow-panel-lg focus-within:border-brand/35 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-2.5 left-0 w-0.5 rounded-full opacity-80"
        style={{ background: `hsl(var(${categoryAccentVar(card.categoryKey)}))` }}
      />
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
        <span aria-hidden>·</span>
        <span>{formatRelativeTime(card.updatedAt)}</span>
        {card.pendingMergeCount > 0 ? (
          <Link
            href={`/docs/${card.id}#pending-merge`}
            title={`标签相关但还没并入主题页：${card.pendingMergeDocs
              .map((doc) => doc.title)
              .join("、")}`}
            className="relative z-10 rounded border border-brand/25 bg-brand/5 px-1 py-0.5 text-brand transition hover:border-brand/40 hover:bg-brand/10"
          >
            待并入 {card.pendingMergeCount}
          </Link>
        ) : null}
        <StatusDot status={card.status} className="ml-auto" />
      </div>
      <Link
        href={`/docs/${card.id}`}
        aria-label={card.title}
        className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
    </article>
  );
}
