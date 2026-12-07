import { redirect } from "next/navigation";

import { ActivityBell } from "@/components/docs/ActivityBell";
import { DocsViewTabs } from "@/components/docs/DocsViewTabs";
import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { WikiHome, type WikiBriefView } from "@/components/wiki/WikiHome";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { prisma } from "@/lib/db";
import { sessionUser } from "@/lib/session";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";
import { BRIEF_TITLE_PREFIX, isBriefPayload } from "@/lib/agent/brief";
import { pickDuplicateBriefProposalIds } from "@/lib/agent/cleanup";
import { parseProposalPayload, type NewDocPayload } from "@/lib/agent/proposals";
import { buildTopicIndex } from "@/lib/wiki/topics";

/**
 * Wiki 首页 /docs/wiki（docs/主题视图与分层知识图谱方案.md §四）。
 *
 * 统一主题页：先回答「今天有什么」，再给重要主题、分类导航、主题卡、
 * 待编译、最近编译与未归档。所有数字都由 `buildTopicIndex` 从真实文档派生，
 * 页面只做取数与装配。
 *
 * 独立 RSC 路由而不是 `/docs?view=wiki`：取数更聚焦（主题 + 简报），
 * URL 可分享可后退，且不让列表页的目录/分页/检索逻辑继续膨胀。
 */
export const dynamic = "force-dynamic";

const BRIEF_PENDING_LIMIT = 50;
const DEDUPE_ACTIVE_STATUSES = ["queued", "running"] as const;

const SYNTHESIS_SELECT = {
  id: true,
  title: true,
  summary: true,
  content: true,
  docKind: true,
  inbox: true,
  folderId: true,
  pinned: true,
  tags: true,
  aiTags: true,
  sourceDocIds: true,
  updatedAt: true,
} as const;

const DOC_SELECT = {
  id: true,
  title: true,
  summary: true,
  docKind: true,
  inbox: true,
  folderId: true,
  pinned: true,
  tags: true,
  aiTags: true,
  sourceDocIds: true,
  updatedAt: true,
} as const;

export default async function WikiPage({
  searchParams,
}: {
  searchParams: Promise<{ cat?: string }>;
}) {
  const user = await sessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/docs/wiki")}`);

  const params = await searchParams;
  const now = Date.now();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);

  const [synthesisRows, docRows, indexRows, folderRows, briefProposalRows, briefDoc, activeBriefTasks] =
    await Promise.all([
      prisma.document.findMany({
        where: { ownerId: user.id, docKind: "synthesis" },
        orderBy: { updatedAt: "desc" },
        take: 500,
        select: SYNTHESIS_SELECT,
      }),
      prisma.document.findMany({
        where: {
          ownerId: user.id,
          inbox: false,
          docKind: { notIn: ["synthesis", "index"] },
        },
        orderBy: { updatedAt: "desc" },
        take: 1000,
        select: DOC_SELECT,
      }),
      prisma.document.findMany({
        where: { ownerId: user.id, inbox: false, docKind: "index" },
        orderBy: { updatedAt: "desc" },
        take: 200,
        select: DOC_SELECT,
      }),
      prisma.folder.findMany({
        where: { ownerId: user.id },
        orderBy: [{ order: "asc" }, { name: "asc" }],
        select: { id: true, name: true, parentId: true },
      }),
      prisma.agentProposal.findMany({
        where: { ownerId: user.id, status: "pending", kind: "new_doc" },
        orderBy: { createdAt: "asc" },
        take: BRIEF_PENDING_LIMIT,
        select: { id: true, payload: true, createdAt: true },
      }),
      prisma.document.findFirst({
        where: {
          ownerId: user.id,
          OR: [{ docKind: "brief" }, { title: { startsWith: BRIEF_TITLE_PREFIX } }],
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
    ]);

  const synthesisIds = synthesisRows.map((row) => row.id);
  const explicitLinks =
    synthesisIds.length > 0
      ? await prisma.documentLink.findMany({
          where: {
            resolved: true,
            sourceId: { in: synthesisIds },
            targetId: { in: synthesisIds },
          },
          select: { sourceId: true, targetId: true },
          take: 2000,
        })
      : [];

  const toInput = (row: typeof docRows[number]) => ({
    ...row,
    updatedAt: row.updatedAt.getTime(),
  });

  const index = buildTopicIndex({
    docs: docRows.map(toInput),
    syntheses: synthesisRows.map((row) => ({
      ...row,
      updatedAt: row.updatedAt.getTime(),
    })),
    indexes: indexRows.map(toInput),
    folders: folderRows,
    existingDocIds: new Set([...synthesisIds, ...docRows.map((row) => row.id), ...indexRows.map((row) => row.id)]),
    explicitLinks: explicitLinks
      .filter((link): link is { sourceId: string; targetId: string } => link.targetId !== null)
      .map((link) => ({ sourceId: link.sourceId, targetId: link.targetId })),
  });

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

  const requestedCategory = (params.cat ?? "").trim();
  const activeCategory = index.categories.some((item) => item.key === requestedCategory)
    ? requestedCategory
    : undefined;

  return (
    <AppShell>
      <AppHeader
        back={{ href: "/", title: "回到首页" }}
        title="Wiki"
        titleExtra={
          <span className="shrink-0 text-xs text-muted-foreground">
            {index.stats.topicCount} 个主题
          </span>
        }
        actions={
          <>
            <WikiImportButton />
            <WikiClipButton />
            <ActivityBell />
          </>
        }
      />
      <div className="mx-auto w-full max-w-6xl px-4 pt-5">
        <DocsViewTabs active="wiki" topicCount={index.stats.topicCount} />
      </div>
      <WikiHome
        index={index}
        brief={brief}
        duplicateBriefCount={duplicateBriefCount}
        activeCategory={activeCategory}
      />
    </AppShell>
  );
}
