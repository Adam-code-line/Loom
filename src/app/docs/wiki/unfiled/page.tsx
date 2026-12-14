import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, ArrowRight, Inbox, Search } from "lucide-react";

import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { SectionSwitcher } from "@/components/knowledge/SectionSwitcher";
import { AppShell } from "@/components/layout/AppShell";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { WikiRail } from "@/components/wiki/WikiRail";
import { WikiSectionTabs } from "@/components/wiki/WikiSectionTabs";
import { prisma } from "@/lib/db";
import { folderPath } from "@/lib/documents/folders";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import { sessionUser } from "@/lib/session";
import {
  buildIndexSections,
  buildRecentUpdates,
  categoriesInScope,
  findWikiSection,
  parseWikiQuery,
  pickCommonPages,
  pickMergeTopics,
  SECTION_ALL_KEY,
  topicsInSection,
  unfiledHref,
} from "@/lib/wiki/navigation";
import { buildWikiIndexNav } from "@/lib/wiki/index-nav";
import { loadKnowledgeBadges, loadTopicIndex } from "@/lib/wiki/load";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";
import { WIKI_INDEX_LIMITS } from "@/lib/wiki/limits";
import { logWikiQueryFallback } from "@/lib/wiki/query-observe";

/**
 * 待整理 /docs/wiki/unfiled（docs/04-知识区与Wiki/知识库左栏与搜索优化方案.md §四 P1）。
 *
 * 「未归档」= 还没有被任何主题页覆盖的正文文档（强/弱归属都不命中）。
 * 之前左栏这一项只指向首页折叠条，看起来像"跳回首页、什么也没发生"。
 * 这里给独立列表：可搜索、可分页、可分享，数据仍来自同一份 TopicIndex。
 */
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

export default async function WikiUnfiledPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string; idx?: string; space?: string; cat?: string }>;
}) {
  const params = await searchParams;
  const user = await sessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/docs/wiki/unfiled")}`);

  const [bundle, folderRows, badges, navigation] = await Promise.all([
    loadTopicIndex(user.id, { withInFlight: true }),
    prisma.folder.findMany({
      where: { ownerId: user.id },
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, parentId: true, order: true },
    }),
    loadKnowledgeBadges(user.id),
    loadWikiIndexTree(user.id),
  ]);
  const index = bundle.index;
  const indexNav = buildWikiIndexNav(navigation);
  const sections = buildIndexSections(indexNav, index.topics);
  const query = parseWikiQuery(params, sections, index.categories);
  logWikiQueryFallback("unfiled", query);
  const section = findWikiSection(sections, query.section);
  const sectionTopics = topicsInSection(index.topics, section);
  const categories = categoriesInScope(index.categories, sectionTopics);
  const commonPages = pickCommonPages(sectionTopics, 5);
  const recentUpdates = buildRecentUpdates(sectionTopics, 8);
  const indexPages = bundle.indexPages;

  const q = (params.q ?? "").trim();
  const keyword = q.toLowerCase();
  const filtered = keyword
    ? index.unfiled.filter((doc) =>
        `${doc.title} ${doc.summary}`.toLowerCase().includes(keyword),
      )
    : index.unfiled;
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const requestedPage = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const page = Math.min(requestedPage, totalPages);
  const pageDocs = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const folderLabels = new Map(
    pageDocs.map((doc) => [
      doc.id,
      doc.folderId
        ? folderPath(folderRows, doc.folderId)
            .map((row) => row.name)
            .join(" / ")
        : "",
    ]),
  );

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[
          { label: "知识库", href: "/docs/wiki" },
          ...(section.key !== SECTION_ALL_KEY ? [{ label: section.title }] : []),
          { label: "待整理" },
        ]}
        meta={
          <span className="shrink-0 text-xs text-muted-foreground">
            {q ? `${filtered.length} / ${index.unfiled.length} 份` : `${index.unfiled.length} 份`}
          </span>
        }
        actions={
          <>
            <form action="/docs/wiki/unfiled" className="relative">
              {section.key !== SECTION_ALL_KEY ? (
                <input type="hidden" name="idx" value={section.key} />
              ) : null}
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                name="q"
                defaultValue={q}
                placeholder="搜索未归档文档"
                className="w-44 rounded-lg border border-foreground/12 bg-background/60 py-1.5 pl-7 pr-2 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60 sm:w-64"
              />
            </form>
            <WikiImportButton />
            <WikiClipButton />
          </>
        }
      />
      <KnowledgeShell
        sidebar={
          <KnowledgeSidebar
            header={<SectionSwitcher sections={sections} activeKey={section.key} />}
            section={section.key}
            view="unfiled"
            categories={categories}
            commonPages={commonPages}
            unfiledCount={index.stats.unfiledCount}
            badges={badges}
          />
        }
        rail={
          <WikiRail
            stats={index.stats}
            recentUpdates={recentUpdates}
            pending={index.pending}
            draftCoveredTags={index.draftCoveredTags}
            mergeTopics={pickMergeTopics(index.topics)}
            draftCount={index.stats.draftCount}
            staleCount={sectionTopics.filter((card) => card.status === "stale").length}
            indexPages={indexPages}
            inFlightCompileTags={bundle.inFlightCompileTags ?? []}
          />
        }
      >
        <div className="space-y-4">
          <WikiSectionTabs sections={sections} activeKey={section.key} />
          <section className="rounded-xl border border-foreground/10 bg-card/40 px-4 py-3">
            <p className="flex items-center gap-2 text-xs font-medium text-foreground">
              <Inbox className="size-3.5 text-muted-foreground" aria-hidden />
              未归档 {index.unfiled.length}
            </p>
            <p className="mt-1 text-3xs leading-relaxed text-muted-foreground">
              未归档 = 还没有被任何主题页覆盖的正文文档。它们不会出现在主题墙与分类门户里，
              可以在这里盘点，再决定归档、打标签或生成主题。
              {section.key !== SECTION_ALL_KEY
                ? "未归档文档不属于任何分区，这里始终是全库口径。"
                : null}
            </p>
            {/* 索引按上限截断时，这里的数量和分页都只是样本内口径，必须说清楚。 */}
            {bundle.truncated.docs ? (
              <p className="mt-1 text-3xs leading-relaxed text-amber-700 dark:text-amber-300">
                文档已超过 {WIKI_INDEX_LIMITS.docs} 篇，本页只统计最近加载的{" "}
                {WIKI_INDEX_LIMITS.docs} 篇，实际数量与页数可能更多。
              </p>
            ) : null}
          </section>

          {index.unfiled.length === 0 ? (
            <EmptyPanel
              title="暂时没有未归档文档"
              hint="库里的正文都已被主题页覆盖，或者还没有正文文档。"
            />
          ) : filtered.length === 0 ? (
            <EmptyPanel
              title={`没有与「${q}」匹配的未归档文档`}
              hint="换个关键词，或清空搜索查看全部。"
              action={{ href: "/docs/wiki/unfiled", label: "清空搜索" }}
            />
          ) : (
            <ul className="space-y-0.5">
              {pageDocs.map((doc) => {
                const plain = markdownToPlainText(doc.summary, 120);
                const folderLabel = folderLabels.get(doc.id) ?? "";
                return (
                  <li key={doc.id}>
                    <Link
                      href={`/docs/${doc.id}`}
                      className="flex min-w-0 items-start gap-2 rounded-lg px-2 py-2 transition hover:bg-secondary/40"
                    >
                      <Inbox
                        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="min-w-0 truncate text-xs font-medium text-foreground">
                            {doc.title}
                          </span>
                          {folderLabel ? (
                            <span className="max-w-full truncate text-3xs text-muted-foreground">
                              {folderLabel}
                            </span>
                          ) : null}
                        </span>
                        {plain ? (
                          <span className="mt-0.5 line-clamp-2 block text-3xs text-muted-foreground">
                            {plain}
                          </span>
                        ) : null}
                        {doc.tags.length > 0 ? (
                          <span className="mt-1 flex flex-wrap gap-1">
                            {doc.tags.slice(0, 4).map((tag) => (
                              <span
                                key={tag}
                                className="rounded border border-foreground/10 bg-secondary/40 px-1.5 py-0.5 text-3xs text-muted-foreground"
                              >
                                #{tag}
                              </span>
                            ))}
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-3xs text-muted-foreground">
                        {formatRelativeTime(doc.updatedAt)}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}

          {totalPages > 1 ? (
            <nav className="flex items-center justify-between gap-2 pt-1 text-2xs text-muted-foreground">
              {page > 1 ? (
                <Link
                  href={unfiledHref({ q, page: page - 1, section: section.key })}
                  className="inline-flex items-center gap-1 transition hover:text-foreground"
                >
                  <ArrowLeft className="size-3" aria-hidden /> 上一页
                </Link>
              ) : (
                <span className="inline-flex items-center gap-1 opacity-40">
                  <ArrowLeft className="size-3" aria-hidden /> 上一页
                </span>
              )}
              <span className="tabular-nums">
                第 {page} / {totalPages} 页
              </span>
              {page < totalPages ? (
                <Link
                  href={unfiledHref({ q, page: page + 1, section: section.key })}
                  className="inline-flex items-center gap-1 transition hover:text-foreground"
                >
                  下一页 <ArrowRight className="size-3" aria-hidden />
                </Link>
              ) : (
                <span className="inline-flex items-center gap-1 opacity-40">
                  下一页 <ArrowRight className="size-3" aria-hidden />
                </span>
              )}
            </nav>
          ) : null}
        </div>
      </KnowledgeShell>
    </AppShell>
  );
}

function EmptyPanel({
  title,
  hint,
  action,
}: {
  title: string;
  hint: string;
  action?: { href: string; label: string };
}) {
  return (
    <section className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center">
      <p className="text-sm text-muted-foreground">{title}</p>
      <p className="mt-1 text-3xs text-muted-foreground">{hint}</p>
      <Link href={action?.href ?? "/docs/all"} className="mt-3 inline-flex text-2xs text-brand hover:underline">
        {action?.label ?? "去全部文档"} →
      </Link>
    </section>
  );
}
