import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { FileSearch, Search } from "lucide-react";

import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { SectionSwitcher } from "@/components/knowledge/SectionSwitcher";
import { AppShell } from "@/components/layout/AppShell";
import { HighlightText } from "@/components/search/HighlightText";
import { CategoryMark } from "@/components/wiki/CategoryMark";
import { StatusDot } from "@/components/wiki/TopicStatusMark";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { WikiRail } from "@/components/wiki/WikiRail";
import { WikiSectionTabs } from "@/components/wiki/WikiSectionTabs";
import { prisma } from "@/lib/db";
import { searchDocumentIds } from "@/lib/documents/search";
import { isIndexDoc, isTopicDoc } from "@/lib/documents/taxonomy";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import { buildSearchSnippet } from "@/lib/search/snippet";
import { sessionUser } from "@/lib/session";
import {
  buildIndexSections,
  buildRecentUpdates,
  categoriesInScope,
  categoryHref,
  findWikiSection,
  parseWikiQuery,
  pickCommonPages,
  pickMergeTopics,
  SECTION_ALL_KEY,
  topicsInSection,
} from "@/lib/wiki/navigation";
import { buildWikiIndexNav, buildIndexPathsByDocId, type WikiIndexPathCrumb } from "@/lib/wiki/index-nav";
import { loadKnowledgeBadges, loadTopicIndex } from "@/lib/wiki/load";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";
import { logWikiQueryFallback } from "@/lib/wiki/query-observe";

/**
 * Wiki 范围搜索 /docs/wiki/search?q=（docs/04-知识区与Wiki/Wiki主界面重构方案.md §9.3）。
 *
 * 复用文档混合检索（词法 + 向量 RRF），结果按「分类 / 主题页 / 文档」分组。
 * 顶部搜索框提交到本路由，不劫持全局命令面板。
 */
export const dynamic = "force-dynamic";

const RESULT_LIMIT = 50;

export default async function WikiSearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; idx?: string; space?: string; cat?: string }>;
}) {
  const params = await searchParams;
  const q = (params.q ?? "").trim();
  const user = await sessionUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(`/docs/wiki/search?q=${encodeURIComponent(q)}`)}`);
  }

  const [bundle, badges, navigation] = await Promise.all([
    loadTopicIndex(user.id, { withInFlight: true }),
    loadKnowledgeBadges(user.id),
    // 结果里的索引路径来自统一树（与首页 / 阅读左栏同源），不在页面拼 Folder 层级。
    loadWikiIndexTree(user.id),
  ]);
  const indexPaths = buildIndexPathsByDocId(navigation);
  const index = bundle.index;
  const indexNav = buildWikiIndexNav(navigation);
  const sections = buildIndexSections(indexNav, index.topics);
  const query = parseWikiQuery(params, sections, index.categories);
  logWikiQueryFallback("search", query);
  const section = findWikiSection(sections, query.section);
  const sectionTopics = topicsInSection(index.topics, section);
  const scopedCategories = categoriesInScope(index.categories, sectionTopics);
  const sectionDocIds = new Set<string>();
  for (const card of sectionTopics) for (const id of card.sourceDocIds) sectionDocIds.add(id);
  for (const id of section.indexIds) sectionDocIds.add(id);
  const inSection = (id: string) => section.key === SECTION_ALL_KEY || sectionDocIds.has(id);
  const commonPages = pickCommonPages(sectionTopics, 5);
  const recentUpdates = buildRecentUpdates(sectionTopics, 8);
  const indexPages = bundle.indexPages;

  const found = q
    ? await searchDocumentIds(
        q,
        { ownerId: user.id, inbox: false },
        { skip: 0, take: RESULT_LIMIT, sort: "relevance" },
      )
    : null;
  const rows =
    found && found.ids.length > 0
      ? await prisma.document.findMany({
          where: { id: { in: found.ids }, ownerId: user.id },
          select: {
            id: true,
            title: true,
            summary: true,
            docKind: true,
            folderId: true,
            tags: true,
            updatedAt: true,
          },
        })
      : [];
  const rowById = new Map(rows.map((row) => [row.id, row]));

  const topicById = new Map(index.topics.map((card) => [card.id, card]));
  const topicResults = found
    ? found.ids.flatMap((id) => {
        const card = topicById.get(id);
        if (!card) return [];
        if (section.key !== SECTION_ALL_KEY && !section.topicIds.has(card.id)) return [];
        return [card];
      })
    : [];
  const docResults = found
    ? found.ids.flatMap((id) => {
        const row = rowById.get(id);
        if (!row || isTopicDoc(row)) return [];
        if (!inSection(row.id)) return [];
        const chunkText = found.chunks?.[id]?.[0]?.text ?? "";
        return [
          {
            id: row.id,
            title: row.title,
            docKind: row.docKind,
            updatedAt: row.updatedAt.getTime(),
            snippet:
              buildSearchSnippet(chunkText, q) ||
              markdownToPlainText(row.summary, 140) ||
              "（代码或结构化内容）",
          },
        ];
      })
    : [];
  const lowered = q.toLowerCase();
  const categoryResults = q
    ? scopedCategories.filter((category) => category.name.toLowerCase().includes(lowered))
    : [];
  const totalResults = topicResults.length + docResults.length + categoryResults.length;

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[
          { label: "知识库", href: "/docs/wiki" },
          ...(section.key !== SECTION_ALL_KEY ? [{ label: section.title }] : []),
          { label: "搜索" },
        ]}
        meta={
          <span className="shrink-0 text-xs text-muted-foreground">
            {q ? `${totalResults} 个结果` : "搜索主题与文档"}
          </span>
        }
        actions={
          <>
            <form action="/docs/wiki/search" className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                name="q"
                defaultValue={q}
                placeholder="搜索主题与文档"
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
            view="search"
            categories={scopedCategories}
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
        <div className="space-y-5">
          <WikiSectionTabs sections={sections} activeKey={section.key} />
          {!q ? (
            <section className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center">
              <FileSearch className="mx-auto size-5 text-muted-foreground" />
              <p className="mt-3 text-sm text-muted-foreground">
                输入关键词，搜索知识库里的主题页、索引页与文档。
              </p>
            </section>
          ) : totalResults === 0 ? (
            <section className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center">
              <p className="text-sm text-muted-foreground">没有找到与「{q}」匹配的内容。</p>
              <Link
                href="/docs/all"
                className="mt-3 inline-flex text-2xs text-brand hover:underline"
              >
                去全部文档里找找 →
              </Link>
            </section>
          ) : (
            <>
              {categoryResults.length > 0 ? (
                <ResultSection title="分类" count={categoryResults.length}>
                  {categoryResults.map((category) => (
                    <li key={category.key}>
                      <Link
                        href={categoryHref(category.key, { section: section.key })}
                        className="flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition hover:bg-secondary/50"
                      >
                        <CategoryMark
                          categoryKey={category.key}
                          categoryName={category.name}
                          className="size-5 rounded"
                        />
                        <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                          <HighlightText text={category.name} query={q} />
                        </span>
                        <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
                          {category.docCount} 个主题
                        </span>
                      </Link>
                    </li>
                  ))}
                </ResultSection>
              ) : null}

              {topicResults.length > 0 ? (
                <ResultSection title="主题页" count={topicResults.length}>
                  {topicResults.map((card) => {
                    const indexPath = indexPaths.get(card.id) ?? [];
                    return (
                    <li key={card.id}>
                      <Link
                        href={`/docs/${card.id}`}
                        className="flex min-w-0 items-start gap-2 rounded-lg px-1.5 py-1.5 transition hover:bg-secondary/50"
                      >
                        <CategoryMark
                          categoryKey={card.categoryKey}
                          categoryName={card.categoryName}
                          className="mt-0.5 size-5 rounded"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <TypeBadge label="主题" />
                            <span className="min-w-0 truncate text-xs font-medium text-foreground">
                              <HighlightText text={card.title} query={q} />
                            </span>
                          </span>
                          <IndexPathLine crumbs={indexPath} />
                          <span className="mt-0.5 line-clamp-2 block break-words text-3xs text-muted-foreground">
                            <HighlightText text={card.lead} query={q} />
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1 text-3xs text-muted-foreground">
                          {formatRelativeTime(card.updatedAt)}
                          <StatusDot status={card.status} />
                        </span>
                      </Link>
                    </li>
                    );
                  })}
                </ResultSection>
              ) : null}

              {docResults.length > 0 ? (
                <ResultSection title="文档" count={docResults.length}>
                  {docResults.map((row) => {
                    const indexPath = indexPaths.get(row.id) ?? [];
                    return (
                    <li key={row.id}>
                      <Link
                        href={`/docs/${row.id}`}
                        className="flex min-w-0 items-start gap-2 rounded-lg px-1.5 py-1.5 transition hover:bg-secondary/50"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <TypeBadge label={isIndexDoc(row) ? "索引" : "文档"} />
                            <span className="min-w-0 truncate text-xs text-foreground">
                              <HighlightText text={row.title} query={q} />
                            </span>
                          </span>
                          <IndexPathLine crumbs={indexPath} />
                          <span className="mt-0.5 line-clamp-2 block break-words text-3xs text-muted-foreground">
                            <HighlightText text={row.snippet} query={q} />
                          </span>
                        </span>
                        <span className="shrink-0 text-3xs text-muted-foreground">
                          {formatRelativeTime(row.updatedAt)}
                        </span>
                      </Link>
                    </li>
                    );
                  })}
                </ResultSection>
              ) : null}
            </>
          )}
        </div>
      </KnowledgeShell>
    </AppShell>
  );
}

function ResultSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section>
      <h2 className="flex items-baseline gap-2 text-sm font-semibold tracking-tight text-foreground">
        {title}
        <span className="text-3xs font-normal tabular-nums text-muted-foreground">{count}</span>
      </h2>
      <ul className="mt-2 space-y-0.5">{children}</ul>
    </section>
  );
}

/** 统一结果类型徽章：主题 / 索引 / 文档。 */
function TypeBadge({ label }: { label: string }) {
  return (
    <span className="shrink-0 rounded border border-foreground/10 bg-secondary/50 px-1 py-0.5 text-3xs leading-none text-muted-foreground">
      {label}
    </span>
  );
}

/**
 * 结果所属的索引路径（统一树 `pathByDocId`，纯展示）。
 *
 * 结果行整块是链接，路径不再嵌套链接（a 内不能有 a）；
 * 需要跳转时点主题 / 文档本身即可。
 */
function IndexPathLine({ crumbs }: { crumbs: WikiIndexPathCrumb[] }) {
  if (crumbs.length === 0) return null;
  return (
    <span className="mt-0.5 block truncate text-3xs text-muted-foreground/80">
      <span className="sr-only">索引路径：</span>
      {crumbs.map((crumb, index) => (
        <span key={crumb.id}>
          {index > 0 ? " / " : ""}
          {crumb.title}
        </span>
      ))}
    </span>
  );
}
