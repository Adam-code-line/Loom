import type { ReactNode } from "react";
import Link from "next/link";
import { FileText, Folder, Star } from "lucide-react";

import { GalleryImage } from "@/components/gallery/GalleryImage";
import { DocList } from "@/components/docs/DocList";
import { formatRelativeTime } from "@/lib/format";
import { groupDocsByDay } from "@/lib/documents/group-days";
import { groupDocsByKind } from "@/lib/documents/group-kind";
import type { DocSummary } from "@/lib/documents/types";

/**
 * 文档列表的两种版式（docs/04-知识区与Wiki/知识视图布局优化方案.md §3.2/§4.6）。
 *
 * 网格：分组后 `auto-fill minmax(250px,1fr)` 铺开，卡片 2 行标题 + 1 行摘要；
 * 列表：同样分组，组标题 sticky，行样式复用 `DocList`。
 * 分组维度由调用方决定：`day`（默认）/ `kind`（裸库按类型）/ `none`
 * （检索按相关度排序时不打乱排序）。分组只覆盖传入的当页数据。
 */

export type DocGroupBy = "day" | "kind" | "none";

function groupDocs(docs: DocSummary[], groupBy: DocGroupBy) {
  if (groupBy === "kind") return groupDocsByKind(docs);
  if (groupBy === "day") return groupDocsByDay(docs);
  return [{ key: 0, label: "", docs }];
}

function titleFor(doc: DocSummary, chunks?: Record<string, Array<{ text: string }>>): string {
  return chunks?.[doc.id]?.[0]?.text?.trim() || doc.excerpt || "（空白文档）";
}

function typeLabel(doc: DocSummary): string {
  if (doc.sourceType === "rss") return "RSS";
  if (doc.sourceType === "clip") return "剪藏";
  return "";
}

export function DocCardGrid({
  docs,
  actions,
  chunks,
  groupBy = "day",
  folderNames,
  unfiledIds,
  covers,
}: {
  docs: DocSummary[];
  actions?: (doc: DocSummary) => ReactNode;
  chunks?: Record<string, Array<{ text: string }>>;
  groupBy?: DocGroupBy;
  /** 目录 id → 名字：传了才在卡片上显示所在文件夹（全部文档视图用）。 */
  folderNames?: Map<string, string>;
  /** 知识轴未归档 id 集合（TopicIndex 派生）：命中才打「未归档」徽标。 */
  unfiledIds?: Set<string>;
  /** 文档 id → 封面（批量取好的；无图文档不在表里，卡片不占位）。 */
  covers?: ReadonlyMap<string, { thumbUrl: string }>;
}) {
  const groups = groupDocs(docs, groupBy);
  return (
    <div className="space-y-7">
      {groups.map((group) => (
        <section key={group.key}>
          {group.label ? (
            <div className="mb-2.5 flex items-baseline gap-2">
              <h3 className="text-xs font-medium text-foreground">{group.label}</h3>
              <span className="text-3xs tabular-nums text-muted-foreground">{group.docs.length} 篇</span>
            </div>
          ) : null}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-2.5">
            {group.docs.map((doc) => (
              <DocCard
                key={doc.id}
                doc={doc}
                actions={actions}
                chunks={chunks}
                folderNames={folderNames}
                unfiledIds={unfiledIds}
                cover={covers?.get(doc.id) ?? null}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function DocCard({
  doc,
  actions,
  chunks,
  folderNames,
  unfiledIds,
  cover,
}: {
  doc: DocSummary;
  actions?: (doc: DocSummary) => ReactNode;
  chunks?: Record<string, Array<{ text: string }>>;
  folderNames?: Map<string, string>;
  unfiledIds?: Set<string>;
  cover?: { thumbUrl: string } | null;
}) {
  const extraTags = Math.max(0, doc.tags.length - 3);
  const type = typeLabel(doc);
  const location = folderNames
    ? doc.folderId
      ? folderNames.get(doc.folderId)
      : "无文件夹"
    : undefined;
  return (
    <article className="group relative flex min-h-28 flex-col rounded-xl border border-foreground/10 bg-card p-3.5 pr-9 shadow-panel transition duration-quick ease-weave hover:-translate-y-0.5 hover:border-brand/35 hover:shadow-panel-lg focus-within:border-brand/35 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
      <Link
        href={`/docs/${doc.id}`}
        aria-label={doc.title}
        className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div className="flex items-start gap-2">
        <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <h4 className="line-clamp-2 text-sm font-medium leading-snug text-foreground">
          {doc.title}
        </h4>
        {doc.pinned ? <Star className="mt-0.5 size-3 shrink-0 fill-brand/20 text-brand" aria-label="置顶" /> : null}
        {unfiledIds?.has(doc.id) ? (
          <span className="mt-0.5 shrink-0 rounded border border-foreground/15 px-1 text-3xs font-normal text-muted-foreground">
            未归档
          </span>
        ) : null}
      </div>
      <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">{titleFor(doc, chunks)}</p>
      {cover ? (
        // 封面是卡片正文的装饰：点击仍是整卡进文档（不额外分流）。
        <GalleryImage
          src={cover.thumbUrl}
          alt=""
          className="pointer-events-none absolute bottom-3 right-3 size-12 rounded-lg border border-foreground/10 bg-muted"
          imageClassName="size-full object-cover transition duration-quick ease-weave group-hover:scale-[1.03] motion-reduce:transition-none"
        />
      ) : null}
      <div
        className={`mt-auto flex flex-wrap items-center gap-x-1.5 gap-y-1 pt-2 text-3xs text-muted-foreground ${
          cover ? "pr-14" : ""
        }`}
      >
        {type ? (
          <span className="rounded border border-foreground/12 bg-secondary/50 px-1 py-0.5">
            {type}
          </span>
        ) : null}
        {doc.tags.slice(0, 3).map((tag) => (
          <span key={tag} className="truncate">
            #{tag}
          </span>
        ))}
        {extraTags > 0 ? <span>+{extraTags}</span> : null}
        {location ? (
          <span className="inline-flex min-w-0 items-center gap-0.5">
            <Folder className="size-2.5 shrink-0 opacity-70" aria-hidden />
            <span className="truncate">{location}</span>
          </span>
        ) : null}
        <span className="ml-auto shrink-0">{formatRelativeTime(doc.updatedAt)}</span>
      </div>
      {actions ? (
        <div className="absolute right-1.5 top-1.5 z-10 flex items-center gap-1 opacity-70 transition group-hover:opacity-100 group-focus-within:opacity-100">
          {actions(doc)}
        </div>
      ) : null}
    </article>
  );
}

export function DocListGroups({
  docs,
  sourceTitles,
  actions,
  chunks,
  groupBy = "day",
  folderNames,
  unfiledIds,
}: {
  docs: DocSummary[];
  sourceTitles: Map<string, string>;
  actions?: (doc: DocSummary) => ReactNode;
  chunks?: Record<string, Array<{ text: string }>>;
  groupBy?: DocGroupBy;
  folderNames?: Map<string, string>;
  unfiledIds?: Set<string>;
}) {
  const groups = groupDocs(docs, groupBy);
  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <section key={group.key}>
          {group.label ? (
            <div className="sticky top-14 z-10 mb-2 flex items-baseline gap-2 bg-background/90 py-1 backdrop-blur">
              <h3 className="text-xs font-medium text-foreground">{group.label}</h3>
              <span className="text-3xs tabular-nums text-muted-foreground">{group.docs.length} 篇</span>
            </div>
          ) : null}
          <DocList docs={group.docs} sourceTitles={sourceTitles} actions={actions} chunks={chunks} folderNames={folderNames} unfiledIds={unfiledIds} />
        </section>
      ))}
    </div>
  );
}
