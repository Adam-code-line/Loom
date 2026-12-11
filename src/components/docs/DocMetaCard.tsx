import Link from "next/link";
import { CalendarClock, ExternalLink, FileText, Layers } from "lucide-react";

import { TagEditor } from "@/components/docs/TagEditor";
import { DocTopics } from "@/components/wiki/TopicContext";
import type { Visibility } from "@/lib/documents/access";
import { formatRelativeTime } from "@/lib/format";

/**
 * 文档元信息卡（docs/04-知识区与Wiki/知识视图布局优化方案.md §4.7 的落地形态）。
 *
 * 原方案把 infobox 放右栏；但 `DocEditor` 在 xl 已有自己的右侧旁注栏
 * （评论 / 本页目录），再加一列会把正文压到 300px 级。这里折中为
 * **标题下的常驻信息带**：更新 / 类型 / 来源 / 依据篇数 / 标签 / 所属主题
 * 一次给全，正文仍走 Editor 自带的目录与评论栏。
 */
export function DocMetaCard({
  docId,
  updatedAt,
  tags,
  canEdit,
  viewer,
  kindLabel,
  source,
  sourceDocCount,
  showTopics,
}: {
  docId: string;
  updatedAt: number;
  tags: string[];
  canEdit: boolean;
  viewer: Visibility;
  kindLabel: string;
  /** 来源对话或外部原文；没有来源时传 null。 */
  source: { label: string; href: string; title?: string; external?: boolean } | null;
  /** 主题页的有效来源篇数；普通文档传 undefined。 */
  sourceDocCount?: number;
  showTopics: boolean;
}) {
  return (
    <section className="mt-5 rounded-2xl border border-foreground/10 bg-card/60 px-4 py-3">
      <dl className="grid gap-x-6 gap-y-2.5 text-2xs sm:grid-cols-2 lg:grid-cols-3">
        <div className="min-w-0">
          <dt className="flex items-center gap-1 text-3xs text-muted-foreground">
            <FileText className="size-3" aria-hidden />
            类型
          </dt>
          <dd className="mt-0.5 truncate text-xs text-foreground">{kindLabel}</dd>
        </div>
        <div className="min-w-0">
          <dt className="flex items-center gap-1 text-3xs text-muted-foreground">
            <CalendarClock className="size-3" aria-hidden />
            更新
          </dt>
          <dd className="mt-0.5 truncate text-xs text-foreground">
            {formatRelativeTime(updatedAt)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="flex items-center gap-1 text-3xs text-muted-foreground">
            {source?.external ? (
              <ExternalLink className="size-3" aria-hidden />
            ) : (
              <Layers className="size-3" aria-hidden />
            )}
            来源
          </dt>
          <dd className="mt-0.5 truncate text-xs text-foreground">
            {source ? (
              source.external ? (
                <a
                  href={source.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={source.title ?? "打开原文（外部内容，结论以原文为准）"}
                  className="underline decoration-foreground/25 underline-offset-4 transition hover:text-foreground"
                >
                  {source.label}
                </a>
              ) : (
                <Link
                  href={source.href}
                  title={source.title}
                  className="underline decoration-foreground/25 underline-offset-4 transition hover:text-foreground"
                >
                  {source.label}
                </Link>
              )
            ) : (
              <span className="text-muted-foreground">本地文档</span>
            )}
            {sourceDocCount !== undefined ? (
              <span className="ml-1.5 text-muted-foreground">
                · {sourceDocCount} 篇依据
              </span>
            ) : null}
          </dd>
        </div>
      </dl>

      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-foreground/[0.08] pt-2.5">
        <span className="text-3xs text-muted-foreground">标签</span>
        <TagEditor id={docId} tags={tags} readOnly={!canEdit} />
      </div>

      {showTopics ? <DocTopics docId={docId} viewer={viewer} /> : null}
    </section>
  );
}
