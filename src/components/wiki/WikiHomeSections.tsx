import Link from "next/link";
import { ArrowRight, Star } from "lucide-react";

import { GalleryImage } from "@/components/gallery/GalleryImage";
import { CategoryMark } from "@/components/wiki/CategoryMark";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import { formatRelativeTime } from "@/lib/format";
import { categoryHref, topicGalleryHref, wikiHref, type WikiPortal } from "@/lib/wiki/navigation";
import { categoryAccentVar } from "@/lib/wiki/style";
import type { TopicCard } from "@/lib/wiki/topics";

/**
 * Wiki 首页中栏的两块门户内容（docs/04-知识区与Wiki/Wiki主界面重构方案.md §6.4）：
 * 精选主题 → 分类门户网格；更新流收进统一更新面板 `WikiUpdatePanel`。
 * 全部数据由 RSC 从 TopicIndex 派生后传入，组件不造数。
 */
export function WikiFeaturedTopics({
  topics,
  section,
}: {
  topics: TopicCard[];
  section: string;
}) {
  if (topics.length === 0) return null;
  const [lead, ...rest] = topics;
  const extras = rest.slice(0, 2);
  const accent = categoryAccentVar(lead.categoryKey);

  return (
    <section>
      <SectionHeading
        title="精选主题"
        hint="置顶与高引用"
        action={{ href: wikiHref({ section, view: "all" }), label: "全部主题" }}
      />
      <div
        className={
          extras.length > 0
            ? "mt-2.5 grid gap-2.5 md:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]"
            : "mt-2.5"
        }
      >
        <article className="group relative flex min-h-32 flex-col overflow-hidden rounded-xl border border-foreground/10 bg-card p-4 shadow-panel transition duration-quick ease-weave hover:-translate-y-0.5 hover:border-brand/35 hover:shadow-panel-lg focus-within:border-brand/35 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundImage: `linear-gradient(135deg, hsl(var(${accent}) / 0.14), transparent 62%)`,
            }}
          />
          <div className="relative flex min-w-0 flex-1 items-stretch gap-3">
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center gap-2">
                <CategoryMark
                  categoryKey={lead.categoryKey}
                  categoryName={lead.categoryName}
                  className="size-6"
                />
                <span className="text-3xs text-muted-foreground">{lead.categoryName}</span>
                {lead.pinned ? (
                  <Star className="size-3.5 fill-brand/20 text-brand" aria-label="置顶" />
                ) : null}
              </div>
              <h3 className="mt-2 line-clamp-2 text-lg font-semibold leading-snug text-foreground transition group-hover:text-brand">
                {lead.title}
              </h3>
              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                {lead.lead}
              </p>
              <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-2.5 text-3xs text-muted-foreground">
                <span>{lead.sourceCount} 篇来源</span>
                {lead.imageCount > 0 ? (
                  <>
                    <span aria-hidden>·</span>
                    <span>{lead.imageCount} 图</span>
                  </>
                ) : null}
                <span aria-hidden>·</span>
                <span>{formatRelativeTime(lead.updatedAt)}</span>
                <StatusDot status={lead.status} className="ml-auto" />
              </div>
            </div>
            {lead.imageCover ? (
              // 封面只是入口：点击进画廊（不打断卡片本体的"打开主题页"）。
              <Link
                href={topicGalleryHref(lead.id)}
                aria-label={`浏览《${lead.title}》的图片`}
                className="relative z-10 w-28 shrink-0 self-start overflow-hidden rounded-lg border border-foreground/10 bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <GalleryImage
                  src={lead.imageCover.thumbUrl}
                  alt=""
                  imageClassName="aspect-[4/3] object-cover transition duration-quick ease-weave group-hover:scale-[1.03] motion-reduce:transition-none"
                />
              </Link>
            ) : null}
          </div>
          <Link
            href={`/docs/${lead.id}`}
            aria-label={lead.title}
            className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </article>

        {extras.length > 0 ? (
          <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-1">
            {extras.map((card) => (
            <article
              key={card.id}
              className="group relative flex items-center gap-2 rounded-xl border border-foreground/10 bg-card/70 p-3 shadow-panel transition hover:border-brand/35 hover:bg-card focus-within:border-brand/35"
            >
              <CategoryMark
                categoryKey={card.categoryKey}
                categoryName={card.categoryName}
                className="size-7"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium text-foreground transition group-hover:text-brand">
                  {card.title}
                </span>
                <span className="mt-0.5 block truncate text-3xs text-muted-foreground">
                  {card.categoryName} · {card.sourceCount} 篇来源
                  {card.imageCount > 0 ? ` · ${card.imageCount} 图` : ""}
                </span>
              </span>
              {card.imageCover ? (
                <Link
                  href={topicGalleryHref(card.id)}
                  aria-label={`浏览《${card.title}》的图片`}
                  className="relative z-10 shrink-0 overflow-hidden rounded-lg border border-foreground/10 bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <GalleryImage
                    src={card.imageCover.thumbUrl}
                    alt=""
                    className="size-14"
                    imageClassName="size-full object-cover transition duration-quick ease-weave group-hover:scale-[1.03] motion-reduce:transition-none"
                  />
                </Link>
              ) : null}
              <StatusDot status={card.status} />
              <Link
                href={`/docs/${card.id}`}
                aria-label={card.title}
                className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </article>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function WikiCategoryPortals({
  portals,
  section,
}: {
  portals: WikiPortal[];
  section: string;
}) {
  if (portals.length === 0) return null;

  return (
    <section>
      <SectionHeading title="分类门户" hint="按文件夹 / 标签自动归类，仅用于筛选" />
      <p className="mt-1 text-3xs text-muted-foreground">
        分类随文档归档自动变化；知识目录里的索引层级与它相互独立。
      </p>
      <div className="mt-2.5 grid gap-2.5 md:grid-cols-2 2xl:grid-cols-3">
        {portals.map((portal) => {
          const href = categoryHref(portal.category.key, { section });
          const accent = categoryAccentVar(portal.category.key);
          return (
            <div
              key={portal.category.key}
              className="flex flex-col rounded-xl border border-foreground/10 bg-card/70 p-3.5 shadow-panel"
            >
              <Link href={href} className="group flex items-center gap-2.5">
                <CategoryMark
                  categoryKey={portal.category.key}
                  categoryName={portal.category.name}
                  className="size-10 rounded-xl"
                  iconClassName="size-5"
                />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-foreground transition group-hover:text-brand">
                    {portal.category.name}
                  </span>
                  <span className="mt-0.5 block text-3xs text-muted-foreground">
                    {portal.category.docCount} 个主题
                  </span>
                </span>
              </Link>

              <ul className="mt-2.5 flex-1 space-y-0.5">
                {portal.topics.map((card) => (
                  <li key={card.id}>
                    <Link
                      href={`/docs/${card.id}`}
                      className="flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-2xs text-foreground transition hover:bg-secondary/50"
                    >
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full"
                        style={{ background: `hsl(var(${accent}))` }}
                      />
                      <span className="truncate">{card.title}</span>
                      <span className="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">
                        {card.sourceCount} 篇
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>

              <Link
                href={href}
                className="mt-1.5 inline-flex items-center gap-1 self-start rounded px-1.5 py-1 text-3xs text-muted-foreground transition hover:text-foreground"
              >
                查看分类 <ArrowRight className="size-3" />
              </Link>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function SectionHeading({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: { href: string; label: string };
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="flex items-baseline gap-2 text-sm font-semibold tracking-tight text-foreground">
        {title}
        {hint ? <span className="text-3xs font-normal text-muted-foreground">{hint}</span> : null}
      </h2>
      {action ? (
        <Link
          href={action.href}
          className="shrink-0 text-2xs text-muted-foreground transition hover:text-foreground"
        >
          {action.label} →
        </Link>
      ) : null}
    </div>
  );
}
