import Link from "next/link";
import {
  AlertCircle,
  ArrowDownToLine,
  BookOpen,
  Boxes,
  Clock,
  Layers,
  Loader2,
  RefreshCw,
  Sparkles,
  Wrench,
} from "lucide-react";

import { CompileTopicButton } from "@/components/wiki/CompileTopicButton";
import { IndexRebuildButton } from "@/components/wiki/IndexRebuildButton";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import type { WikiCatalogPage } from "@/components/wiki/types";
import { KnowledgeFact, KnowledgeRail, KnowledgeRailSection } from "@/components/knowledge/KnowledgeRail";
import { formatRelativeTime } from "@/lib/format";
import {
  WIKI_RAIL_MAINTENANCE_ANCHOR,
  WIKI_RAIL_PENDING_ANCHOR,
  type WikiRecentUpdate,
} from "@/lib/wiki/navigation";
import type { PendingTopic, TopicCard, TopicIndex } from "@/lib/wiki/topics";

/**
 * Wiki 右信息栏（docs/04-知识区与Wiki/Wiki主界面重构方案.md §6.4）：
 * 知识库概况 → 最新主题更新 → 待处理 → 维护。
 *
 * 与中栏「最近更新」同源但用途不同：中栏给浏览，右栏给"刚刚发生了什么"，
 * 因此限制条数、只保留标题/分类/时间/状态点。≥1024px 吸顶。
 */
export function WikiRail({
  stats,
  recentUpdates,
  pending,
  mergeTopics,
  draftCount,
  staleCount,
  indexPages,
  inFlightCompileTags = [],
}: {
  stats: TopicIndex["stats"];
  recentUpdates: WikiRecentUpdate[];
  pending: PendingTopic[];
  /** 有「待并入」文档的主题（已按数量降序，最多展示前 3 个）。 */
  mergeTopics: TopicCard[];
  draftCount: number;
  staleCount: number;
  indexPages: WikiCatalogPage[];
  /** 在途 wiki_compile 的 tag：对应按钮显示「处理中…」并禁用。 */
  inFlightCompileTags?: string[];
}) {
  return (
    <KnowledgeRail>
      <KnowledgeRailSection title="知识库概况" icon={<Boxes className="size-3.5 text-muted-foreground" />}>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-2xs">
            <KnowledgeFact label="主题" value={stats.topicCount} />
            <KnowledgeFact label="覆盖文档" value={`${stats.coveredDocs}/${stats.totalDocs}`} />
            <KnowledgeFact label="待并入" value={stats.pendingMergeDocs} />
            <KnowledgeFact label="待生成主题" value={stats.pendingCount} />
            <KnowledgeFact label="草稿" value={draftCount} />
            <KnowledgeFact label="未归档" value={stats.unfiledCount} />
          </dl>
          <p className="mt-2 text-3xs text-muted-foreground">
            最近整理 {stats.lastCompiledAt ? formatRelativeTime(stats.lastCompiledAt) : "—"}
          </p>
        </KnowledgeRailSection>

        {recentUpdates.length > 0 ? (
          <KnowledgeRailSection title="最新主题更新" icon={<Clock className="size-3.5 text-brand" />}>
            <ol className="relative space-y-1 border-l border-foreground/10 pl-3">
              {recentUpdates.slice(0, 8).map((update) => (
                <li key={update.id} className="relative">
                  <span
                    aria-hidden
                    className="absolute -left-[15px] top-2 size-1.5 rounded-full bg-brand/60"
                  />
                  <Link href={`/docs/${update.id}`} className="group block min-w-0">
                    <span className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-xs text-foreground transition group-hover:text-brand">
                        {update.title}
                      </span>
                      <StatusDot status={update.status} />
                    </span>
                    <span className="mt-0.5 block text-3xs text-muted-foreground">
                      {update.categoryName} · {formatRelativeTime(update.updatedAt)}
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
            <Link
              href="/docs/wiki/updates"
              className="mt-2 inline-flex text-2xs text-muted-foreground transition hover:text-foreground"
            >
              全部更新 →
            </Link>
          </KnowledgeRailSection>
        ) : null}

        <KnowledgeRailSection
          id={WIKI_RAIL_PENDING_ANCHOR}
          title="待处理"
          icon={<AlertCircle className="size-3.5 text-brand" />}
        >
          <ul className="space-y-1 text-2xs">
            <PendingLine href="/today?view=all#review" label="草稿" count={draftCount} />
            <PendingLine href="/docs/wiki/updates" label="可能过期" count={staleCount} />
            <PendingLine
              href={`#${WIKI_RAIL_PENDING_ANCHOR}`}
              label="待并入"
              count={stats.pendingMergeDocs}
            />
            <PendingLine
              href={`#${WIKI_RAIL_PENDING_ANCHOR}`}
              label="待生成主题"
              count={pending.length}
            />
          </ul>
          <p className="mt-1.5 text-3xs leading-relaxed text-muted-foreground">
            待并入 = 已有主题页、但来源还没声明的文档（Agent 会自动整理，签收在任务台）；
            待生成主题 = 还没有主题页的标签簇（点「生成主题」新建）。过期主题重整、签收与收件箱整理在任务台。
          </p>

          {mergeTopics.length > 0 ? (
            <div className="mt-2">
              <div className="mb-1 flex items-center gap-1 text-3xs font-medium text-muted-foreground">
                <ArrowDownToLine className="size-3" aria-hidden />
                待并入主题
              </div>
              <ul className="space-y-1.5">
                {mergeTopics.slice(0, 3).map((topic) => {
                  const tag = topic.tags[0];
                  const merging = Boolean(tag && inFlightCompileTags.includes(tag));
                  const preview = topic.pendingMergeDocs.slice(0, 2);
                  const rest = topic.pendingMergeDocs.length - preview.length;
                  return (
                    <li
                      key={topic.id}
                      className="rounded-lg border border-foreground/10 bg-card px-2 py-1.5"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Link
                          href={`/docs/${topic.id}#pending-merge`}
                          className="flex min-w-0 flex-1 items-center gap-1.5"
                          title={`${topic.pendingMergeCount} 篇文档待并入《${topic.title}》：${topic.pendingMergeDocs
                            .map((doc) => doc.title)
                            .join("、")}`}
                        >
                          <Layers className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                          <span className="min-w-0 flex-1 truncate text-2xs text-foreground">
                            {topic.title}
                          </span>
                          <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
                            {topic.pendingMergeCount} 篇
                          </span>
                        </Link>
                        {merging ? (
                          <span className="inline-flex shrink-0 items-center gap-1 text-3xs text-muted-foreground">
                            <Loader2 className="size-3 animate-spin" aria-hidden />
                            整理中
                          </span>
                        ) : null}
                      </div>
                      {preview.length > 0 ? (
                        <ul className="mt-1 space-y-0.5 pl-5">
                          {preview.map((doc) => (
                            <li key={doc.id}>
                              <Link
                                href={`/docs/${doc.id}`}
                                className="block truncate text-3xs text-muted-foreground transition hover:text-brand"
                              >
                                {doc.title}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {rest > 0 ? (
                        <Link
                          href={`/docs/${topic.id}#pending-merge`}
                          className="mt-0.5 block pl-5 text-3xs text-brand hover:underline"
                        >
                          还有 {rest} 篇 →
                        </Link>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {pending.length > 0 ? (
            <div className="mt-2">
              <div className="mb-1 flex items-center gap-1 text-3xs font-medium text-muted-foreground">
                <Sparkles className="size-3" aria-hidden />
                待生成主题
              </div>
              <ul className="space-y-1.5">
                {pending.slice(0, 3).map((item) => (
                  <li
                    key={item.tag}
                    className="flex min-w-0 items-center gap-1.5 rounded-lg border border-foreground/10 bg-card px-2 py-1.5"
                  >
                    <Sparkles className="size-3 shrink-0 text-brand" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-2xs text-foreground">{item.tag}</span>
                    <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
                      {item.docCount} 篇
                    </span>
                    <CompileTopicButton
                      tag={item.tag}
                      size="sm"
                      inFlight={inFlightCompileTags.includes(item.tag)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </KnowledgeRailSection>

        <KnowledgeRailSection
          id={WIKI_RAIL_MAINTENANCE_ANCHOR}
          title="维护"
          icon={<Wrench className="size-3.5 text-muted-foreground" />}
        >
          {indexPages.length > 0 ? (
            <ul className="space-y-0.5">
              {indexPages.map((page) => (
                <li key={page.id}>
                  <Link
                    href={`/docs/${page.id}`}
                    className="flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-2xs text-muted-foreground transition hover:bg-secondary/50 hover:text-foreground"
                    title={
                      page.frozen
                        ? "人工编辑过索引页，自动维护已暂停（用下方「索引」显式重建可恢复）"
                        : "由主题页写入自动维护"
                    }
                  >
                    <BookOpen className="size-3 shrink-0" aria-hidden />
                    <span className="truncate">{page.title}</span>
                    {page.frozen ? (
                      <span className="shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1 text-3xs text-amber-700 dark:text-amber-300">
                        已冻结
                      </span>
                    ) : null}
                    {typeof page.updatedAt === "number" ? (
                      <span className="ml-auto shrink-0 text-3xs tabular-nums">
                        {formatRelativeTime(page.updatedAt)}
                      </span>
                    ) : null}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-2xs text-muted-foreground">还没有自动生成的完整索引。</p>
          )}
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            <Link href="/docs/graph" className={TOOL_CLASS}>
              <RefreshCw className="size-3.5" aria-hidden />
              图谱
            </Link>
            <IndexRebuildButton className="w-full justify-center px-2 py-2 text-2xs" />
          </div>
        </KnowledgeRailSection>
    </KnowledgeRail>
  );
}

function PendingLine({ href, label, count }: { href: string; label: string; count: number }) {
  return (
    <li>
      <Link
        href={href}
        className="flex items-center justify-between rounded-lg px-1.5 py-1 text-muted-foreground transition hover:bg-secondary/50 hover:text-foreground"
      >
        <span>{label}</span>
        <span className="tabular-nums">{count}</span>
      </Link>
    </li>
  );
}

const TOOL_CLASS =
  "flex items-center justify-center gap-1.5 rounded-lg border border-foreground/10 bg-card px-2 py-2 text-2xs text-foreground transition hover:border-brand/40 hover:text-brand";
