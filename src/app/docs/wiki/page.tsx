import { Search } from "lucide-react";

import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { AppShell } from "@/components/layout/AppShell";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiHome } from "@/components/wiki/WikiHome";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { redirectToLogin, sessionUser } from "@/lib/session";
import { loadIndexCovers } from "@/lib/media/gallery";
import { loadTodayDigest } from "@/lib/today/digest";
import { loadWikiHome } from "@/lib/today/wiki-home";
import { parseWikiQuery, buildIndexSections, findWikiSection, SECTION_ALL_KEY } from "@/lib/wiki/navigation";
import { logWikiQueryFallback } from "@/lib/wiki/query-observe";
import { buildWikiIndexNav } from "@/lib/wiki/index-nav";
import { loadWikiSectionUpdates, loadWikiSinceLastVisit } from "@/lib/wiki/updates";

/**
 * 知识库首页 /docs/wiki（docs/04-知识区与Wiki/Wiki主界面重构方案.md）。
 *
 * 文档区的默认首页：分区 Tab 切换内容宇宙，有根索引时渲染分区门户
 * （简介 / 瓦片 / 教程 / 精选 / 更新），没有根索引时降级为知识目录 + 分类门户。
 * `/docs` 已 308 重定向到这里，原始文档列表迁到 `/docs/all`。
 *
 * 所有数字都由 `buildTopicIndex` 从真实文档派生，页面只做取数与装配。
 */
export const dynamic = "force-dynamic";

export default async function WikiPage({
  searchParams,
}: {
  searchParams: Promise<{ idx?: string; cat?: string; space?: string; view?: string; q?: string }>;
}) {
  const user = await sessionUser();
  if (!user) return redirectToLogin("/docs/wiki");

  const params = await searchParams;

  const { bundle, brief, duplicateBriefCount, badges, navigation, wikiSeenAt } =
    await loadWikiHome(user.id);
  const index = bundle.index;
  const indexNav = buildWikiIndexNav(navigation);
  const sections = buildIndexSections(indexNav, index.topics);

  const query = parseWikiQuery(params, sections, index.categories);
  logWikiQueryFallback("home", query);
  const section = findWikiSection(sections, query.section);
  // 「自你上次来」只在「全部」默认门户视图：服务端按旧游标算摘要供顶部一次性弹层，客户端挂载后推进游标。
  const trackWikiSeen =
    section.key === SECTION_ALL_KEY && !query.category && query.view !== "all";
  const context = { navigation, topics: index.topics };
  // 分区门户封面：根索引 + 直属子索引（子树口径与主题卡一致，一次批量扫描）。
  const coverIndexIds = [
    ...(section.rootIndexId ? [section.rootIndexId] : []),
    ...section.children.filter((tile) => tile.kind === "index").map((tile) => tile.id),
  ];
  // 今日上下文的更新活动与「最近更新」同源（`listWikiUpdates`）：四路并行发起，
  // 免去首页串行再扫一遍更新流（微条 / 面板 / 自你上次来 / 封面互不依赖）。
  const [digest, sectionUpdates, sinceLastVisit, indexCovers] = await Promise.all([
    loadTodayDigest({ ownerId: user.id, bundle, badges, brief, updateContext: context }),
    loadWikiSectionUpdates(user.id, { sectionKey: section.key, context }),
    trackWikiSeen
      ? loadWikiSinceLastVisit(user.id, wikiSeenAt, context)
      : Promise.resolve(null),
    loadIndexCovers(user.id, coverIndexIds),
  ]);
  const currentCategory = query.category
    ? index.categories.find((category) => category.key === query.category)?.name
    : undefined;
  const breadcrumb = [
    { label: "知识库", href: "/docs/wiki" },
    ...(section.key !== SECTION_ALL_KEY ? [{ label: section.title }] : []),
    ...(currentCategory ? [{ label: currentCategory }] : []),
  ];

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={breadcrumb}
        meta={
          <span className="shrink-0 text-xs text-muted-foreground">
            {index.stats.topicCount} 个主题
          </span>
        }
        actions={
          <>
            <form action="/docs/wiki/search" className="relative hidden sm:block">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                name="q"
                placeholder="搜索知识库"
                className="w-40 rounded-lg border border-foreground/12 bg-background/60 py-1.5 pl-7 pr-2 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60 md:w-56"
              />
            </form>
            <WikiImportButton />
            <WikiClipButton />
          </>
        }
      />
      <WikiHome
        index={index}
        indexNav={indexNav}
        sections={sections}
        docs={bundle.docs}
        digest={digest}
        duplicateBriefCount={duplicateBriefCount}
        query={query}
        indexPages={bundle.indexPages}
        badges={badges}
        inFlightCompileTags={bundle.inFlightCompileTags ?? []}
        truncated={bundle.truncated}
        sectionUpdates={sectionUpdates}
        sinceLastVisit={sinceLastVisit}
        trackWikiSeen={trackWikiSeen}
        lastSeenAt={trackWikiSeen ? wikiSeenAt : null}
        indexCovers={indexCovers}
      />
    </AppShell>
  );
}
