import { redirect } from "next/navigation";
import { Search } from "lucide-react";

import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { AppShell } from "@/components/layout/AppShell";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiHome } from "@/components/wiki/WikiHome";
import type { WikiBriefView } from "@/components/wiki/types";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { prisma } from "@/lib/db";
import { getWikiSeenAt } from "@/lib/notifications/cursor";
import { sessionUser } from "@/lib/session";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import { briefDocWhere } from "@/lib/documents/taxonomy";
import { isBriefPayload } from "@/lib/agent/brief";
import { pickDuplicateBriefProposalIds } from "@/lib/agent/cleanup";
import { parseProposalPayload, type NewDocPayload } from "@/lib/agent/proposals";
import { parseWikiQuery, buildIndexSections, findWikiSection, SECTION_ALL_KEY } from "@/lib/wiki/navigation";
import { logWikiQueryFallback } from "@/lib/wiki/query-observe";
import { loadKnowledgeBadges, loadTopicIndex } from "@/lib/wiki/load";
import { loadAdjudications } from "@/lib/wiki/adjudication-load";
import { buildWikiIndexNav } from "@/lib/wiki/index-nav";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";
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

const BRIEF_PENDING_LIMIT = 50;
import { IN_FLIGHT_TASK_STATUSES } from "@/lib/agent/task-status";

const DEDUPE_ACTIVE_STATUSES = IN_FLIGHT_TASK_STATUSES;

export default async function WikiPage({
  searchParams,
}: {
  searchParams: Promise<{ idx?: string; cat?: string; space?: string; view?: string; q?: string }>;
}) {
  const user = await sessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/docs/wiki")}`);

  const params = await searchParams;
  const now = Date.now();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);

  const [
    bundle,
    briefProposalRows,
    briefDoc,
    activeBriefTasks,
    badges,
    navigation,
    wikiSeenAt,
    adjudications,
  ] =
    await Promise.all([
      loadTopicIndex(user.id, { withInFlight: true }),
      prisma.agentProposal.findMany({
        where: { ownerId: user.id, status: "pending", kind: "new_doc" },
        orderBy: { createdAt: "asc" },
        take: BRIEF_PENDING_LIMIT,
        select: { id: true, payload: true, createdAt: true },
      }),
      prisma.document.findFirst({
        where: {
          ownerId: user.id,
          ...briefDocWhere(),
        },
        orderBy: { updatedAt: "desc" },
        select: { id: true, title: true, summary: true, content: true, updatedAt: true },
      }),
      prisma.agentTask.findMany({
        where: {
          ownerId: user.id,
          kind: "daily_brief",
          status: { in: [...DEDUPE_ACTIVE_STATUSES] },
        },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, status: true, createdAt: true },
      }),
      loadKnowledgeBadges(user.id),
      // 主目录与阅读左栏共用同一棵树：首页不再从分类另建一套层级。
      loadWikiIndexTree(user.id),
      getWikiSeenAt(user.id),
      // 只取待裁决总数做入口提示带（itemLimit=0 不拉条目与可编辑集）。
      loadAdjudications(user.id, { itemLimit: 0 }),
    ]);
  const index = bundle.index;
  const indexNav = buildWikiIndexNav(navigation);
  const sections = buildIndexSections(indexNav, index.topics);

  // ── 今日上下文：在飞 → 待签收 → 已定稿 → 空 ──
  const briefProposals = briefProposalRows.flatMap((row) => {
    const payload = parseProposalPayload("new_doc", row.payload) as NewDocPayload | null;
    if (!payload || !isBriefPayload(payload)) return [];
    return [{ row, payload }];
  });
  const latestBrief = briefProposals.at(-1) ?? null;
  const activeBrief = activeBriefTasks[0] ?? null;

  let brief: WikiBriefView = { state: "empty" };
  if (activeBrief) {
    brief = {
      state: "active",
      taskId: activeBrief.id,
      taskStatus: activeBrief.status,
      isToday: activeBrief.createdAt.getTime() >= todayStart.getTime(),
    };
  } else if (latestBrief) {
    brief = {
      state: "pending",
      title: latestBrief.payload.title,
      preview: markdownToPlainText(latestBrief.payload.content, 320),
      timeLabel: formatRelativeTime(latestBrief.row.createdAt.getTime()),
      isToday: latestBrief.row.createdAt.getTime() >= todayStart.getTime(),
    };
  } else if (briefDoc) {
    brief = {
      state: "doc",
      title: briefDoc.title,
      preview: markdownToPlainText(briefDoc.summary || briefDoc.content, 320),
      timeLabel: formatRelativeTime(briefDoc.updatedAt.getTime()),
      docId: briefDoc.id,
      isToday: briefDoc.updatedAt.getTime() >= todayStart.getTime(),
    };
  }

  const duplicateBriefCount =
    Math.max(0, activeBriefTasks.length - 1) +
    pickDuplicateBriefProposalIds(
      briefProposals.map(({ row }) => ({
        id: row.id,
        payload: row.payload,
        createdAt: row.createdAt,
      })),
    ).length;

  const query = parseWikiQuery(params, sections, index.categories);
  logWikiQueryFallback("home", query);
  const section = findWikiSection(sections, query.section);
  // 「自你上次来」只在「全部」默认门户视图：服务端按旧游标算摘要供顶部一次性弹层，客户端挂载后推进游标。
  const trackWikiSeen =
    section.key === SECTION_ALL_KEY && !query.category && query.view !== "all";
  const context = { navigation, topics: index.topics };
  const [sectionUpdates, sinceLastVisit] = await Promise.all([
    loadWikiSectionUpdates(user.id, { sectionKey: section.key, context }),
    trackWikiSeen
      ? loadWikiSinceLastVisit(user.id, wikiSeenAt, context)
      : Promise.resolve(null),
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
        brief={brief}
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
        adjudicationSummary={{
          total: adjudications.total,
          scanTruncated: adjudications.scanTruncated,
        }}
      />
    </AppShell>
  );
}
