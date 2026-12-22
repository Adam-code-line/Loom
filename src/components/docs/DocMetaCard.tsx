import Link from "next/link";
import { ArrowUpRight, CalendarClock, ExternalLink, FileCheck2, FileText, Layers } from "lucide-react";

import { DocPromoteButton } from "@/components/docs/DocPromoteButton";
import { TagEditor } from "@/components/docs/TagEditor";
import { DocTopics } from "@/components/wiki/TopicContext";
import type { Visibility } from "@/lib/documents/access";
import { formatRelativeTime } from "@/lib/format";

/**
 * 文档元信息卡（docs/04-知识区与Wiki/知识视图布局优化方案.md §4.7 的落地形态）。
 *
 * 两种形态，同一份数据：
 *
 *   - `band`（默认）：**标题下的常驻信息带**，窄屏（<xl）用——那里没有右栏，
 *     信息带就是唯一入口；
 *   - `rail`：xl 宽屏放进右侧常驻信息栏（`DocInfoRail`），做成单列紧凑排版，
 *     把标题到正文那一整排都收进阅读列，右页边不再空出一大块。
 *
 * 右栏不再是"额外一列"：它占的是 `DocEditor` 本来就为评论预留的 18rem
 * 沟槽，评论收起时显示信息、展开时切评论，正文宽度全程不变。
 */
export function DocMetaCard({
  docId,
  updatedAt,
  tags,
  viewer,
  kindLabel,
  source,
  sourceDocCount,
  showTopics,
  inbox,
  isOwner,
  variant = "band",
}: {
  docId: string;
  updatedAt: number;
  tags: string[];
  viewer: Visibility;
  kindLabel: string;
  /** 来源对话或外部原文；没有来源时传 null。 */
  source: { label: string; href: string; title?: string; external?: boolean } | null;
  /** 主题页的有效来源篇数；普通文档传 undefined。 */
  sourceDocCount?: number;
  showTopics: boolean;
  /** 是否仍在草稿区：决定状态行与转正入口。 */
  inbox: boolean;
  /** 转正是个人整理动作（与「⋯」菜单同口径），仅 owner 渲染按钮。 */
  isOwner: boolean;
  /** band = 标题下信息带（<xl）；rail = 右栏紧凑形态（xl）。 */
  variant?: "band" | "rail";
}) {
  const rail = variant === "rail";
  return (
    <section
      className={
        rail
          ? "text-2xs"
          : "mt-5 rounded-2xl border border-foreground/10 bg-card/60 px-4 py-3"
      }
    >
      <dl
        className={
          rail
            ? "grid gap-y-2.5 text-2xs"
            : "grid gap-x-6 gap-y-2.5 text-2xs sm:grid-cols-2 lg:grid-cols-4"
        }
      >
        <div className="min-w-0">
          <dt className="flex items-center gap-1 text-3xs text-muted-foreground">
            <FileCheck2 className="size-3" aria-hidden />
            状态
          </dt>
          <dd className="mt-0.5 truncate text-xs">
            {inbox ? (
              <span className="rounded border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-3xs text-warning">
                草稿
              </span>
            ) : (
              <span className="text-foreground">已转正</span>
            )}
          </dd>
        </div>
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
                  title={source.title ?? `打开原文：${source.href}`}
                  aria-label={source.title ?? `打开原文：${source.href}`}
                  className="group/source inline-flex max-w-full items-center gap-1 rounded-sm text-xs font-medium text-foreground underline decoration-foreground/40 underline-offset-4 transition hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  <span className="min-w-0 truncate">{source.label}</span>
                  <span className="shrink-0 text-3xs font-normal text-muted-foreground transition group-hover/source:text-foreground">
                    打开原文
                  </span>
                  <ArrowUpRight
                    className="size-3 shrink-0 text-muted-foreground transition group-hover/source:text-foreground"
                    aria-hidden
                  />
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

      {/* 草稿说明 + 转正入口：只在草稿出现，解释"草稿意味着什么"，
          不再把唯一的出口留在「⋯」菜单里。 */}
      {inbox ? (
        <div
          className={
            rail
              ? "mt-3 rounded-lg border border-brand/25 bg-brand/[0.05] px-2.5 py-2"
              : "mt-2.5 rounded-xl border border-brand/25 bg-brand/[0.05] px-3 py-2.5"
          }
        >
          <p className="text-2xs leading-relaxed text-muted-foreground">
            草稿不进搜索、主题页编译，也不会作为 AI 的知识素材。确认内容后可以转为正式文档。
          </p>
          {isOwner ? <DocPromoteButton docId={docId} className="mt-2" /> : null}
        </div>
      ) : null}

      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-foreground/[0.08] pt-2.5">
        <span className="text-3xs text-muted-foreground">标签</span>
        {/* 标签是个人整理字段（PATCH_FIELD_SCOPE=owner）：接收者只读。 */}
        <TagEditor id={docId} tags={tags} readOnly={!isOwner} />
      </div>

      {showTopics ? <DocTopics docId={docId} viewer={viewer} /> : null}
    </section>
  );
}
