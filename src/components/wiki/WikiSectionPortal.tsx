import Link from "next/link";
import { ArrowRight, BookOpen } from "lucide-react";

import { GalleryImage } from "@/components/gallery/GalleryImage";
import { SectionMark } from "@/components/wiki/SectionMark";
import { SectionHeading } from "@/components/wiki/WikiHomeSections";
import { GenerateIndexIntroButton } from "@/components/wiki/GenerateIndexIntroButton";
import { formatRelativeTime } from "@/lib/format";
import {
  wikiHref,
  type WikiSection,
  type WikiSectionTile,
  type WikiSectionTilesView,
  type WikiTutorialDoc,
} from "@/lib/wiki/navigation";
import type { TopicImageCover } from "@/lib/wiki/topics";

/**
 * 分区门户（docs/04-知识区与Wiki/索引即分区方案.md §5.2 / P2）：
 * 简介卡（索引页导语，D5）→ 瓦片组（≤12，D6）→ 教程行（D2）。
 * 全部数据由 RSC 传入共享投影，组件不查库、不自拼统计（§7.2-14/15）。
 *
 * 导语由 AI 创建索引后自动生成（docs/04-知识区与Wiki/索引导语自动生成.md）；
 * 卡片底部留手动入口，`frozen`（人改过索引页）时只显示停用说明。
 */
export function WikiSectionIntro({
  section,
  lead,
  frozen = false,
  cover = null,
}: {
  section: WikiSection;
  lead?: string;
  frozen?: boolean;
  /** 根索引子树封面（与主题卡同一推导口径）；null = 无图不占位。 */
  cover?: TopicImageCover | null;
}) {
  if (!section.rootIndexId) return null;

  return (
    <section className="rounded-xl border border-foreground/10 bg-card p-4 shadow-panel">
      <div className="flex items-start gap-3">
        <SectionMark sectionKey={section.key} title={section.title} className="size-10 text-sm" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <h2 className="text-base font-semibold tracking-tight text-foreground">
              {section.title}
            </h2>
            <span className="text-3xs tabular-nums text-muted-foreground">
              {section.topicCount} 个主题 · {section.docCount} 篇来源
              {section.indexIds.size > 1 ? ` · ${section.indexIds.size} 个索引` : ""}
            </span>
          </div>
          <p
            className={
              lead
                ? "mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground"
                : "mt-1.5 text-xs leading-relaxed text-muted-foreground"
            }
          >
            {lead || "索引页还没有导语。可以让 AI 先生成一段，或打开索引页自己写。"}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
            <Link
              href={`/docs/${section.rootIndexId}`}
              className="inline-flex items-center gap-1 text-2xs text-brand underline-offset-2 transition hover:underline"
            >
              打开索引页 <ArrowRight className="size-3" aria-hidden />
            </Link>
            {frozen ? (
              <span className="text-2xs text-muted-foreground">
                导语已人工编辑，自动生成已停用
              </span>
            ) : (
              <GenerateIndexIntroButton
                docId={section.rootIndexId}
                hasIntro={Boolean(lead)}
              />
            )}
          </div>
        </div>
        {cover ? (
          <GalleryImage
            src={cover.thumbUrl}
            alt=""
            className="hidden w-28 shrink-0 rounded-lg border border-foreground/10 bg-muted sm:block"
            imageClassName="aspect-[4/3] object-cover"
          />
        ) : null}
      </div>
    </section>
  );
}

/** 「未归入索引」是虚拟分区：没有索引页可打开，只诚实说明去向。 */
export function WikiUnplacedHint({ count }: { count: number }) {
  return (
    <p className="rounded-xl border border-dashed border-foreground/15 bg-card/40 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
      这 {count} 个主题还没有放进任何索引，暂时收在这里。把它们编入索引后，就会出现在对应分区的门面。
      <Link
        href="/docs/wiki/structure"
        className="ml-2 text-brand underline-offset-2 transition hover:underline"
      >
        维护索引 →
      </Link>
    </p>
  );
}

export function WikiSectionTiles({
  section,
  view,
}: {
  section: WikiSection;
  view: WikiSectionTilesView;
}) {
  if (view.tiles.length === 0) return null;
  const truncated = view.total > view.tiles.length;

  return (
    <section>
      <SectionHeading
        title="分区目录"
        hint="子索引与主题"
        action={
          truncated
            ? { href: wikiHref({ section: section.key, view: "all" }), label: "查看全部" }
            : undefined
        }
      />
      <div className="mt-2.5 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {view.tiles.map((tile) => (
          <SectionTile key={`${tile.kind}-${tile.id}`} tile={tile} />
        ))}
      </div>
      {truncated ? (
        <p className="mt-1.5 text-3xs text-muted-foreground">
          共 {view.total} 项，这里显示前 {view.tiles.length} 项。
        </p>
      ) : null}
    </section>
  );
}

function SectionTile({ tile }: { tile: WikiSectionTile }) {
  return (
    <Link
      href={`/docs/${tile.id}`}
      className="group flex items-center gap-2.5 rounded-xl border border-foreground/10 bg-card/70 p-3 shadow-panel transition duration-quick ease-weave hover:-translate-y-0.5 hover:border-brand/35 hover:bg-card motion-reduce:transition-none motion-reduce:hover:translate-y-0"
    >
      {tile.imageCover ? (
        <GalleryImage
          src={tile.imageCover.thumbUrl}
          alt=""
          className="size-10 shrink-0 rounded-lg border border-foreground/10 bg-muted"
          imageClassName="size-full object-cover transition duration-quick ease-weave group-hover:scale-[1.03] motion-reduce:transition-none"
        />
      ) : (
        <SectionMark sectionKey={tile.id} title={tile.title} className="size-8" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium text-foreground transition group-hover:text-brand">
          {tile.title}
        </span>
        <span className="mt-0.5 block text-3xs text-muted-foreground">
          {tile.kind === "index" ? `索引 · ${tile.count} 个主题` : `${tile.count} 篇来源`}
        </span>
      </span>
      <ArrowRight
        className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100"
        aria-hidden
      />
    </Link>
  );
}

export function WikiTutorials({ tutorials }: { tutorials: WikiTutorialDoc[] }) {
  if (tutorials.length === 0) return null;

  return (
    <section>
      <SectionHeading title="教程" hint="分区来源中带「教程」标签的文档" />
      <ul className="mt-2.5 grid gap-2 sm:grid-cols-2">
        {tutorials.map((doc) => (
          <li key={doc.id}>
            <Link
              href={`/docs/${doc.id}`}
              className="group flex min-w-0 items-start gap-2.5 rounded-xl border border-foreground/10 bg-card/70 p-3 transition hover:border-brand/35 hover:bg-card"
            >
              <BookOpen className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium text-foreground transition group-hover:text-brand">
                  {doc.title}
                </span>
                {doc.summary ? (
                  <span className="mt-0.5 line-clamp-1 block text-3xs text-muted-foreground">
                    {doc.summary}
                  </span>
                ) : null}
                <span className="mt-0.5 block text-3xs text-muted-foreground">
                  {formatRelativeTime(doc.updatedAt)}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
