import Link from "next/link";
import { ArrowRight, Clock, Star } from "lucide-react";

import { CategoryMark } from "@/components/wiki/CategoryMark";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import { formatRelativeTime } from "@/lib/format";
import { categoryHref, wikiHref, type WikiPortal, type WikiRecentUpdate } from "@/lib/wiki/navigation";
import { categoryAccentVar } from "@/lib/wiki/style";
import type { TopicCard } from "@/lib/wiki/topics";

/**
 * Wiki 首页中栏的三块门户内容（docs/04-知识区与Wiki/Wiki主界面重构方案.md §6.4）：
 * 精选主题 → 分类门户网格 → 最近更新。
 * 全部数据由 RSC 从 TopicIndex 派生后传入，组件不造数。
 */
export function WikiFeaturedTopics({
  topics,
  space,
}: {
  topics: TopicCard[];
  space: string;
}) {
  if (topics.length === 0) return null;
  const [lead, ...rest] = topics;
  const accent = categoryAccentVar(lead.categoryKey);

  return (
    <section>
      <SectionHeading
        title="精选主题"
        hint="置顶与高引用"
        action={{ href: wikiHref({ space, view: "all" }), label: "全部主题" }}
      />
      <div className="mt-2.5 grid gap-2.5 md:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <article className="group relative flex min-h-32 flex-col overflow-hidden rounded-xl border border-foreground/10 bg-card p-4 shadow-panel transition duration-quick ease-weave hover:-translate-y-0.5 hover:border-brand/35 hover:shadow-panel-lg focus-within:border-brand/35 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundImage: `linear-gradient(135deg, hsl(var(${accent}) / 0.14), transparent 62%)`,
            }}
          />
          <div className="relative flex items-center gap-2">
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
          <h3 className="relative mt-2 line-clamp-2 text-lg font-semibold leading-snug text-foreground transition group-hover:text-brand">
            {lead.title}
          </h3>
          <p className="relative mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
            {lead.lead}
          </p>
          <div className="relative mt-auto flex flex-wrap items-center gap-1.5 pt-2.5 text-3xs text-muted-foreground">
            <span>{lead.sourceCount} 篇来源</span>
            <span aria-hidden>·</span>
            <span>{formatRelativeTime(lead.updatedAt)}</span>
            {lead.pendingMergeCount > 0 ? (
              <Link
                href={`/docs/${lead.id}#pending-merge`}
                title={`标签相关但还没并入主题页：${lead.pendingMergeDocs
                  .map((doc) => doc.title)
                  .join("、")}`}
                className="relative z-10 rounded border border-brand/25 bg-brand/5 px-1 py-0.5 text-brand transition hover:border-brand/40 hover:bg-brand/10"
              >
                待并入 {lead.pendingMergeCount}
              </Link>
            ) : null}
            <StatusDot status={lead.status} className="ml-auto" />
          </div>
          <Link
            href={`/docs/${lead.id}`}
            aria-label={lead.title}
            className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </article>

        <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-1">
          {rest.slice(0, 2).map((card) => (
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
                  {card.pendingMergeCount > 0 ? (
                    <Link
                      href={`/docs/${card.id}#pending-merge`}
                      className="relative z-10 text-brand hover:underline"
                    >
                      {" "}
                      · 待并入 {card.pendingMergeCount}
                    </Link>
                  ) : null}
                </span>
              </span>
              <StatusDot status={card.status} />
              <Link
                href={`/docs/${card.id}`}
                aria-label={card.title}
                className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

export function WikiCategoryPortals({
  portals,
  space,
}: {
  portals: WikiPortal[];
  space: string;
}) {
  if (portals.length === 0) return null;

  return (
    <section>
      <SectionHeading title="分类门户" hint="按分类浏览主题入口" />
      <div className="mt-2.5 grid gap-2.5 md:grid-cols-2 2xl:grid-cols-3">
        {portals.map((portal) => {
          const href = categoryHref(portal.category.key);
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

export function WikiRecentUpdates({ updates }: { updates: WikiRecentUpdate[] }) {
  if (updates.length === 0) return null;

  return (
    <section id="wiki-updates">
      <SectionHeading
        title="最近更新"
        hint="按更新时间倒序"
        action={{ href: "/docs/wiki/updates", label: "全部更新" }}
      />
      <ol className="mt-2 space-y-0.5">
        {updates.map((update) => (
          <li key={update.id}>
            <Link
              href={`/docs/${update.id}`}
              className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1.5 transition hover:bg-secondary/40"
            >
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full"
                style={{ background: `hsl(var(${categoryAccentVar(update.categoryKey)}))` }}
              />
              <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                {update.title}
              </span>
              <span className="hidden shrink-0 text-3xs text-muted-foreground sm:inline">
                {update.categoryName}
              </span>
              <span className="flex shrink-0 items-center gap-1 text-3xs text-muted-foreground">
                <Clock className="size-3" aria-hidden />
                {formatRelativeTime(update.updatedAt)}
              </span>
              <StatusDot status={update.status} />
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

function SectionHeading({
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
