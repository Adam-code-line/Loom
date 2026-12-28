import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, FileText, MessageSquare, Search, Sparkles, X } from "lucide-react";
import { DocCardGrid, DocListGroups } from "@/components/docs/DocCardGrid";
import { DocList } from "@/components/docs/DocList";
import { DocRowActions } from "@/components/docs/DocRowActions";
import { DocViewToggle } from "@/components/docs/DocViewToggle";
import { DocsRail } from "@/components/docs/DocsRail";
import { FolderTree, type FolderItem } from "@/components/docs/FolderTree";
import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { prisma } from "@/lib/db";
import { loadVisibility } from "@/lib/documents/access";
import {
  loadCompiledKindCounts,
  loadDocListPage,
  loadDraftList,
  loadFolderDocCounts,
  loadQuickFilterCounts,
  loadRecentTopics,
  loadSharedDocs,
  loadSourceTitles,
  loadTagFacets,
} from "@/lib/documents/list";
import { DOC_KINDS, docKindLabel, INDEX_DOC_KIND, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { loadProfileDocId } from "@/lib/documents/profile";
import { loadSourceImageBadges } from "@/lib/media/gallery";
import { redirectToLogin, sessionUser } from "@/lib/session";
import { AppShell } from "@/components/layout/AppShell";
import { buildTree, descendantIds, flattenTree, folderPath } from "@/lib/documents/folders";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { ProfileDocButton } from "@/components/docs/ProfileDocButton";
import { loadKnowledgeBadges, loadTopicIndex } from "@/lib/wiki/load";
import { WIKI_INDEX_LIMITS } from "@/lib/wiki/limits";
import { WIKI_SEED_PROMPTS } from "@/lib/wiki/seed-prompts";
import { SEED_PAGES } from "@/lib/wiki/seed-pages";

/**
 * 全部文档 /docs/all
 *
 * 文档区的二级入口（主界面是 `/docs/wiki`）：整页走 RSC 直读库
 * （列表没有实时性要求）：服务端渲染首屏就有内容，也少一层客户端状态。
 *
 * 三种筛选叠在 URL 上（`?folder=&tag=&q=&page=`）：可分享、可后退、可直接拼。
 * 这一页刻意不做客户端筛——它筛的是正文与目录，必须服务端参与。
 *
 * 分组（决策 #1）：**草稿**（inbox，每会话一份）单独一块、**不参与分页**；
 * 已转正文档（inbox=false，含主题页/索引页/简报）才分页。否则"第 2 页里混着两条草稿"会让页码失去意义。
 *
 * 分组维度：裸库（没建目录）按类型分组，有目录体系按更新日；分组只覆盖当页。
 * `folder=none` 是「无文件夹」虚拟目录（Zotero Unfiled Items 模式），进共享读模型。
 */
export const dynamic = "force-dynamic";

const PAGE_SIZE = 20;
/** 草稿区最多几条：它天然只有"每个会话一份"，20 条足够覆盖真实使用。 */
const DRAFT_LIMIT = 20;

export default async function DocsPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    folder?: string;
    tag?: string;
    kind?: string;
    page?: string;
    sub?: string;
    sort?: string;
    view?: string;
    coverage?: string;
  }>;
}) {
  const params = await searchParams;
  const q = (params.q ?? "").trim();
  const tag = (params.tag ?? "").trim().toLowerCase();
  const folder = (params.folder ?? "").trim();
  // 无文件夹虚拟目录（Zotero Unfiled Items 模式）：folder=none 不是真实目录 id。
  const unfiled = folder === "none";
  // 知识轴筛选：没被任何主题页覆盖（与 Wiki 待整理同一份 TopicIndex）。
  const coverageUnfiled = params.coverage === "unfiled";
  // 类型筛选（智库实施方案 任务 0.1）：只认合法枚举，其它值当没选。
  const kind = (params.kind ?? "").trim() as (typeof DOC_KINDS)[number] | "";
  const validKind = kind !== "" && DOC_KINDS.includes(kind) ? kind : "";
  const includeSub = params.sub !== "0";
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  // 展示形态走 URL（可分享/可后退）：缺省网格，`view=list` 才切列表。
  const view: "grid" | "list" = params.view === "list" ? "list" : "grid";

  // 归属过滤（上线前准备方案 §1.3）：文档列表只看自己的。
  // 会话失效（cookie 过期 / 换库后旧 cookie）→ 送登录页，而不是 404——
  // middleware 只探 cookie 存在性，真正的会话验证在这里，失效必须是可恢复的。
  const user = await sessionUser();
  if (!user) {
    const next = new URLSearchParams();
    if (q) next.set("q", q);
    if (folder) next.set("folder", folder);
    if (tag) next.set("tag", tag);
    if (validKind) next.set("kind", validKind);
    if (coverageUnfiled) next.set("coverage", "unfiled");
    if (page > 1) next.set("page", String(page));
    const nextQuery = next.toString();
    return redirectToLogin(`/docs/all${nextQuery ? `?${nextQuery}` : ""}`);
  }

  const [folderRows, badges, vis, topicBundle, profileDoc] = await Promise.all([
    prisma.folder.findMany({
      where: { ownerId: user.id },
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, parentId: true, order: true },
    }),
    loadKnowledgeBadges(user.id),
    // 「与我共享」（团队协作 §3.2/§七）：谓词反查，接收者侧不落库任何东西。
    loadVisibility(user.id),
    // 知识轴覆盖：与 Wiki 首页/待整理页同一份 TopicIndex（同上限，数字永远一致）。
    loadTopicIndex(user.id),
    // 画像入口（A7）：已有画像就直接打开，没有才新建；入口只此一处。
    loadProfileDocId(user.id),
  ]);

  // 未归档 id 集合只认 TopicIndex 的派生结果，页面不做第二份覆盖判定。
  const topicUnfiledIds = new Set(topicBundle.index.unfiled.map((doc) => doc.id));
  const coverageTruncated = topicBundle.truncated.docs;

  const folderItems: FolderItem[] = flattenTree(buildTree(folderRows)).map((node) => ({
    id: node.id,
    name: node.name,
    parentId: node.parentId,
    depth: node.depth,
  }));

  // 目录参数可能指向一个已经被删掉的目录：当作没选，不要给空白页。
  const activeFolder = folderItems.some((item) => item.id === folder) ? folder : "";
  const folderIds = activeFolder
    ? includeSub
      ? descendantIds(folderRows, activeFolder)
      : [activeFolder]
    : null;

  const showDrafts = !activeFolder && !unfiled && !coverageUnfiled && !tag && !validKind && page === 1;
  const skip = (page - 1) * PAGE_SIZE;
  const sortRelevance = params.sort === "relevance";

  // 目录 / 标签 / 类型进共享读模型：页面不再自己拼草稿状态过滤与计数口径。
  const scope = {
    ownerId: user.id,
    folderIds,
    unfiled: unfiled || undefined,
    docIds: coverageUnfiled ? [...topicUnfiledIds] : undefined,
    tag: tag || undefined,
    docKind: validKind || undefined,
  };

  const [published, draftList, folderCountData, kindCounts, quickCounts, tags, sharedDocs, recentTopics] =
    await Promise.all([
      loadDocListPage(scope, q, {
        skip,
        take: PAGE_SIZE,
        sort: sortRelevance ? "relevance" : "recent",
      }),
      showDrafts
        ? loadDraftList(scope, q, DRAFT_LIMIT)
        : Promise.resolve({ docs: [], total: 0, truncated: false }),
      loadFolderDocCounts(user.id),
      loadCompiledKindCounts(user.id),
      // faceted 计数：角标等于"点进去能拿到几篇"，空组合在点击前就可见。
      loadQuickFilterCounts(scope, q, [...topicUnfiledIds]),
      loadTagFacets(user.id),
      loadSharedDocs(vis, 20),
      loadRecentTopics(user.id, 3),
    ]);

  const docs = published.docs;
  const publishedTotal = published.total;
  const hitChunks = published.chunks;
  const drafts = draftList.docs;
  // 网格卡封面：与主题卡同一批量口径（正式文档、排除被并页、只看本人），
  // 只有含图文档才有封面，无图不占位；列表视图不取（行式排版放不下）。
  const covers =
    view === "grid" && docs.length > 0
      ? (await loadSourceImageBadges(user.id, docs.map((doc) => doc.id))).covers
      : undefined;
  const { byFolder: folderCounts, unfiled: unfiledCount } = folderCountData;
  /** 草稿总数来自 count，不是列表长度：`take` 截断不影响它（AGENTS §7.2-17）。 */
  const draftCount = draftList.total;

  // 含子目录的数量：删除目录时要说清"会影响多少份"，筛选时也要能一眼看出总量。
  // 口径与主列表一致（只数已转正），否则左栏合计和"命中 N 份"对不上。
  const totals: Record<string, number> = {};
  for (const item of folderItems) {
    totals[item.id] = descendantIds(folderRows, item.id).reduce(
      (sum, id) => sum + (folderCounts[id] ?? 0),
      0,
    );
  }

  // 非检索态按更新时间重排后再分组（pin 只作为徽标，不把旧文档顶到最前）；
  // 检索态保留服务端排序（相关度时尤其不能重排）。
  const orderedDocs = q ? docs : [...docs].sort((a, b) => b.updatedAt - a.updatedAt);
  // 分组维度：裸库（没建目录）按类型回答"我有哪些知识"；有目录体系按天。
  // 分组只覆盖当页数据，跨页时 hint 里说清楚（§7.2-17）。
  const groupByKind = folderItems.length === 0 && !q && !tag && !validKind;
  const groupBy: "day" | "kind" | "none" =
    q && sortRelevance ? "none" : groupByKind ? "kind" : "day";
  // 所在文件夹只在「全部文档」视图展示：筛了目录/无文件夹后每张卡都同一个位置，是重复信息。
  const folderNames =
    !activeFolder && !unfiled
      ? new Map(folderItems.map((item) => [item.id, item.name]))
      : undefined;
  // 未归档徽标同理：筛了未归档后每张卡都带徽标，是重复信息（§6.1）。
  const coverageMarks = coverageUnfiled ? undefined : topicUnfiledIds;

  // 来源会话标题：sourceConversationId 不是外键（定稿即断开），单独查一次。
  const allDocs = [...drafts, ...docs];
  const sourceIds = [
    ...new Set(allDocs.map((doc) => doc.sourceConversationId).filter(Boolean)),
  ] as string[];
  const sourceTitles = await loadSourceTitles(sourceIds);

  const breadcrumb = activeFolder ? folderPath(folderRows, activeFolder) : [];
  const totalPages = Math.max(1, Math.ceil(publishedTotal / PAGE_SIZE));

  // 上限诚实标注：TopicIndex 默认只判最近 N 篇正式文档，超限时徽标与计数都不完整。
  const coverageNote = coverageTruncated
    ? ` · 未归档判定基于最近 ${WIKI_INDEX_LIMITS.docs} 篇正式文档`
    : "";
  const listHint = coverageUnfiled
    ? `没有被任何主题页覆盖的正式文档 · 与知识库待整理同一口径${coverageNote}`
    : unfiled
      ? "不在任何文件夹里的定稿 · 用行尾「移动到…」放入文件夹"
      : activeFolder
        ? undefined
        : (groupBy === "kind"
            ? `按类型分组 · 组内按更新时间${totalPages > 1 ? " · 分组只覆盖本页" : ""}`
            : "从对话里定稿出来的稿子 · 按更新日分组") + coverageNote;

  const linkWith = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    const merged = {
      q,
      folder: unfiled ? "none" : activeFolder,
      tag,
      kind: validKind,
      page: String(page),
      sort: sortRelevance ? "relevance" : undefined,
      view: view === "list" ? "list" : undefined,
      coverage: coverageUnfiled ? "unfiled" : undefined,
      ...patch,
    };
    for (const [key, value] of Object.entries(merged)) {
      if (value) next.set(key, value);
    }
    const query = next.toString();
    return query ? `/docs/all?${query}` : "/docs/all";
  };
  const hasFilters = Boolean(q || tag || activeFolder || unfiled || coverageUnfiled || validKind);

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[{ label: "知识库", href: "/docs/wiki" }, { label: "全部文档" }]}
        meta={<span className="shrink-0 text-xs text-muted-foreground">{publishedTotal} 份</span>}
        actions={
          <>
            {/* 搜索用原生 GET 表单：回车即提交，URL 可分享、可后退，不需要客户端状态。
                隐藏字段把当前目录 / 标签带上，否则搜一次就把筛选丢了。 */}
            <form action="/docs/all" className="relative">
              {unfiled ? (
                <input type="hidden" name="folder" value="none" />
              ) : activeFolder ? (
                <input type="hidden" name="folder" value={activeFolder} />
              ) : null}
              {tag ? <input type="hidden" name="tag" value={tag} /> : null}
              {validKind ? <input type="hidden" name="kind" value={validKind} /> : null}
              {coverageUnfiled ? <input type="hidden" name="coverage" value="unfiled" /> : null}
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                name="q"
                defaultValue={q}
                placeholder="搜索标题与正文"
                className="w-44 rounded-lg border border-foreground/12 bg-background/60 py-1.5 pl-7 pr-2 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60 sm:w-64"
              />
            </form>
            {/* 批量导入入口（可感知方案 阶段四 G）：老资料迁移是冷启动
                最短路径——放在搜索旁，"往库里添东西"的语义位置。 */}
            <WikiImportButton />
            <WikiClipButton />
            <ProfileDocButton existingDocId={profileDoc ?? undefined} />
          </>
        }
      />

      <KnowledgeShell
        sidebar={
          <KnowledgeSidebar
            view="docs"
            badges={badges}
            context={
              <>
                <FolderTree
                  folders={folderItems}
                  counts={folderCounts}
                  totals={totals}
                  total={publishedTotal}
                  unfiledCount={unfiledCount}
                  activeId={unfiled ? "none" : activeFolder || undefined}
                  q={q || undefined}
                />
                <QuickFilters
                  kindCounts={kindCounts}
                  comboByKind={quickCounts.byKind}
                  validKind={validKind}
                  unfiledCount={topicUnfiledIds.size}
                  comboUnfiled={quickCounts.unfiled}
                  coverageUnfiled={coverageUnfiled}
                  linkWith={linkWith}
                />
              </>
            }
          />
        }
        rail={
          <DocsRail
            totalDocs={publishedTotal}
            draftCount={draftCount}
            topicCount={kindCounts.get(TOPIC_DOC_KIND) ?? 0}
            recentTopics={recentTopics.map((row) => ({
              id: row.id,
              title: row.title,
              updatedAt: row.updatedAt.getTime(),
            }))}
          />
        }
      >
        <div className="min-w-0">
            {/* 当前位置 + 已生效的筛选：每一项都能单独摘掉 */}
            {hasFilters ? (
              <div className="mb-4 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                {breadcrumb.length > 0 ? (
                  <span className="inline-flex items-center gap-1">
                    {breadcrumb.map((node, index) => (
                      <span key={node.id} className="inline-flex items-center gap-1">
                        {index > 0 ? <span aria-hidden>/</span> : null}
                        <Link href={linkWith({ folder: node.id, page: undefined })} className="hover:text-foreground">
                          {node.name}
                        </Link>
                      </span>
                    ))}
                  </span>
                ) : null}
                <ActiveFilterChips
                  q={q}
                  tag={tag}
                  unfiled={unfiled}
                  coverageUnfiled={coverageUnfiled}
                  validKind={validKind}
                  linkWith={linkWith}
                />
                <span>
                  命中 {publishedTotal} 份{draftCount > 0 ? `，另有 ${draftCount} 份草稿` : ""}
                </span>
                {coverageUnfiled ? (
                  <Link
                    href="/docs/wiki/unfiled"
                    className="hover:text-foreground"
                    title="知识库待整理页：同一份未归档列表，可搜索、带文件夹路径"
                  >
                    去知识库待整理页 →
                  </Link>
                ) : null}
                {q ? (
                  <>
                    <span aria-hidden>·</span>
                    <Link
                      href={linkWith({ sort: undefined, page: undefined })}
                      className={sortRelevance ? "hover:text-foreground" : "font-medium text-foreground"}
                    >
                      最近
                    </Link>
                    <Link
                      href={linkWith({ sort: "relevance", page: undefined })}
                      className={sortRelevance ? "font-medium text-foreground" : "hover:text-foreground"}
                    >
                      相关度
                    </Link>
                  </>
                ) : null}
              </div>
            ) : null}

            {/* 窄屏库状态（右栏在 <1280 隐藏时接管；不重复主题列表）。 */}
            <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground xl:hidden print:hidden">
              <span className="text-foreground">{publishedTotal} 篇</span>
              <span aria-hidden>·</span>
              <span>{kindCounts.get(TOPIC_DOC_KIND) ?? 0} 个主题</span>
              {draftCount > 0 ? (
                <>
                  <span aria-hidden>·</span>
                  <span>{draftCount} 份草稿</span>
                </>
              ) : null}
            </div>

            {/* 网格/列表切换。类型与覆盖筛选已收进左栏「快捷筛选」组（入口唯一）。 */}
            <div className="mb-5 flex flex-wrap items-center justify-end gap-2 print:hidden">
              <DocViewToggle
                view={view}
                gridHref={linkWith({ view: undefined, page: undefined })}
                listHref={linkWith({ view: "list", page: undefined })}
              />
            </div>

            {tags.length > 0 ? (
              <div className="mb-5 flex flex-wrap items-center gap-1.5 print:hidden">
                {tags.map(([name, count]) => (
                  <Link
                    key={name}
                    href={linkWith({ tag: tag === name ? undefined : name, page: undefined })}
                    className={`rounded border px-1.5 py-0.5 text-3xs transition ${
                      tag === name
                        ? "border-brand/40 bg-brand/10 text-brand"
                        : "border-foreground/12 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground"
                    }`}
                  >
                    #{name}
                    <span className="ml-1 tabular-nums opacity-60">{count}</span>
                  </Link>
                ))}
              </div>
            ) : null}

            {allDocs.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-foreground/15 p-10 text-center">
                <FileText className="mx-auto size-5 text-muted-foreground" />
                {hasFilters ? (
                  <div className="mt-3 space-y-3 text-sm text-muted-foreground">
                    <p>这个筛选组合下没有文档</p>
                    <div className="flex flex-wrap items-center justify-center gap-2 text-2xs">
                      <ActiveFilterChips
                        q={q}
                        tag={tag}
                        unfiled={unfiled}
                        coverageUnfiled={coverageUnfiled}
                        validKind={validKind}
                        linkWith={linkWith}
                      />
                    </div>
                    {validKind || coverageUnfiled ? (
                      <p className="text-2xs">类型一次只生效一个；未归档可与类型叠加。</p>
                    ) : null}
                    <Link
                      href={linkWith({
                        q: undefined,
                        folder: undefined,
                        tag: undefined,
                        kind: undefined,
                        coverage: undefined,
                        page: undefined,
                      })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/15 px-3 py-1.5 text-xs text-foreground transition hover:border-foreground/30"
                    >
                      清除全部筛选
                    </Link>
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-muted-foreground">
                    还没有文档。在对话里对一条回答点
                    <span className="mx-1 rounded border border-foreground/12 bg-card px-1.5 py-0.5 font-mono text-2xs text-foreground">
                      存为文档
                    </span>
                    ，它就会出现在这里。
                  </p>
                )}
                {!hasFilters ? (
                  <>
                    <Link
                      href="/c/new"
                      className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background transition hover:opacity-90"
                    >
                      <MessageSquare className="size-3.5" />
                      去对话
                    </Link>
                    {/* 智库启动区（可感知方案 阶段一）：一键建主题页 + 示例入口。
                        卡片走 /c/new?q= 链接——ChatPanel 的 initialPrompt 会自动发送，
                        与对话欢迎区是同一条通路、两种入口。 */}
                    <div className="mx-auto mt-6 grid max-w-lg grid-cols-1 gap-3 text-left sm:grid-cols-2">
                      {WIKI_SEED_PROMPTS.map((seed) => (
                        <Link
                          key={seed.title}
                          href={`/c/new?q=${encodeURIComponent(seed.prompt)}`}
                          className="rounded-xl border border-foreground/10 bg-card px-4 py-3 shadow-panel transition hover:border-foreground/25 hover:shadow-panel-lg"
                        >
                          <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                            <Sparkles className="size-3.5 text-brand" />
                            {seed.title}
                          </span>
                          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                            {seed.description}
                          </span>
                        </Link>
                      ))}
                    </div>
                    <p className="mt-5 text-xs text-muted-foreground">
                      先看看主题页长什么样：
                      {SEED_PAGES.map((seed, i) => (
                        <span key={seed.slug}>
                          {i > 0 ? "、" : ""}
                          <Link
                            href={`/docs/seed/${seed.slug}`}
                            className="text-foreground underline-offset-2 hover:underline"
                          >
                            {seed.title}
                          </Link>
                        </span>
                      ))}
                    </p>
                  </>
                ) : null}
              </div>
            ) : null}

            {drafts.length > 0 ? (
              <DocSection
                title="草稿"
                hint={
                  draftList.truncated
                    ? `每个会话一份；共 ${draftCount} 份，这里只列出最近 ${DRAFT_LIMIT} 份`
                    : "每个会话一份，继续存会追加到同一份"
                }
                className="mb-10"
              >
                <DocList
                  docs={drafts}
                  sourceTitles={sourceTitles}
                  actions={(doc) => (
                    <DocRowActions
                      id={doc.id}
                      pinned={doc.pinned}
                      folderId={doc.folderId}
                      folders={folderItems}
                    />
                  )}
                />
              </DocSection>
            ) : null}

            {docs.length > 0 ? (
              <DocSection
                title={
                  coverageUnfiled
                    ? "未归档文档"
                    : unfiled
                      ? "无文件夹文档"
                      : activeFolder
                        ? "文档"
                        : "全部文档"
                }
                hint={listHint}
              >
                {view === "grid" ? (
                  <DocCardGrid
                    docs={orderedDocs}
                    chunks={hitChunks}
                    groupBy={groupBy}
                    folderNames={folderNames}
                    unfiledIds={coverageMarks}
                    covers={covers}
                    actions={(doc) => (
                      <DocRowActions
                        id={doc.id}
                        pinned={doc.pinned}
                        folderId={doc.folderId}
                        folders={folderItems}
                      />
                    )}
                  />
                ) : (
                  <DocListGroups
                    docs={orderedDocs}
                    sourceTitles={sourceTitles}
                    chunks={hitChunks}
                    groupBy={groupBy}
                    folderNames={folderNames}
                    unfiledIds={coverageMarks}
                    actions={(doc) => (
                      <DocRowActions
                        id={doc.id}
                        pinned={doc.pinned}
                        folderId={doc.folderId}
                        folders={folderItems}
                      />
                    )}
                  />
                )}
              </DocSection>
            ) : null}

            {sharedDocs.length > 0 ? (
              <DocSection
                title="与我共享"
                hint="别人授给你的文档；AI 上下文注入会带上它们，站内检索只查你自己的文档"
                className="mt-10"
              >
                {/* 接收者不做目录/置顶等个人整理动作（§3.2：不落库），无 actions。 */}
                <DocList docs={sharedDocs} sourceTitles={sourceTitles} />
              </DocSection>
            ) : null}

            {totalPages > 1 ? (
              <nav className="mt-6 flex items-center justify-between text-2xs text-muted-foreground print:hidden">
                {page > 1 ? (
                  <Link
                    href={linkWith({ page: String(page - 1) })}
                    className="inline-flex items-center gap-1 rounded border border-foreground/12 bg-card px-2 py-1 transition hover:text-foreground"
                  >
                    <ChevronLeft className="size-3" />
                    上一页
                  </Link>
                ) : (
                  <span />
                )}
                <span className="tabular-nums">
                  {page} / {totalPages}
                </span>
                {page < totalPages ? (
                  <Link
                    href={linkWith({ page: String(page + 1) })}
                    className="inline-flex items-center gap-1 rounded border border-foreground/12 bg-card px-2 py-1 transition hover:text-foreground"
                  >
                    下一页
                    <ChevronRight className="size-3" />
                  </Link>
                ) : (
                  <span />
                )}
              </nav>
            ) : null}
          </div>
      </KnowledgeShell>
    </AppShell>
  );
}

/** 左栏「快捷筛选」组：类型（编译知识两类）+ 覆盖（未归档）。
 *  与文件夹组同一语法：行 = 筛选开关 + 计数角标 + 选中高亮。
 *  计数是 faceted：忽略本组自身选择、吃其它全部筛选——角标等于点进去能拿到几篇。
 *  全局 0 隐藏行；组合 0 灰态禁用（互斥 / 空组合在点击前可见）；选中行恒可点（为了摘掉）。
 *  标签是 faceted 云，留在主区不进这里。 */
function QuickFilters({
  kindCounts,
  comboByKind,
  validKind,
  unfiledCount,
  comboUnfiled,
  coverageUnfiled,
  linkWith,
}: {
  kindCounts: Map<string, number>;
  comboByKind: Map<string, number>;
  validKind: string;
  unfiledCount: number;
  comboUnfiled: number;
  coverageUnfiled: boolean;
  linkWith: (patch: Record<string, string | undefined>) => string;
}) {
  const rows = [
    ...[TOPIC_DOC_KIND, INDEX_DOC_KIND].map((kind) => ({
      key: kind as string,
      label: docKindLabel(kind),
      globalCount: kindCounts.get(kind) ?? 0,
      count: comboByKind.get(kind) ?? 0,
      active: validKind === kind,
      href: linkWith({ kind: validKind === kind ? undefined : kind, page: undefined }),
    })),
    {
      key: "coverage",
      label: "未归档",
      globalCount: unfiledCount,
      count: comboUnfiled,
      active: coverageUnfiled,
      href: linkWith({ coverage: coverageUnfiled ? undefined : "unfiled", page: undefined }),
    },
  ].filter((row) => row.globalCount > 0);
  if (rows.length === 0) return null;
  return (
    <div className="mt-5 text-sm">
      <span className="px-1 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
        快捷筛选
      </span>
      <nav className="mt-1.5 space-y-0.5">
        {rows.map((row) =>
          row.active || row.count > 0 ? (
            <Link
              key={row.key}
              href={row.href}
              className={`flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs transition ${
                row.active
                  ? "bg-foreground/[0.06] font-medium text-foreground"
                  : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              }`}
            >
              <span className="truncate">{row.label}</span>
              <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">{row.count}</span>
            </Link>
          ) : (
            <span
              key={row.key}
              title="叠加当前筛选后为 0 篇"
              className="flex cursor-default items-center justify-between gap-2 rounded-md px-2 py-1 text-xs text-muted-foreground/60"
            >
              <span className="truncate">{row.label}</span>
              <span className="shrink-0 text-3xs tabular-nums">0</span>
            </span>
          ),
        )}
      </nav>
    </div>
  );
}

/** 已生效筛选 chips（每项可单独摘掉）：顶部摘要条与空态诊断共用同一份语法。 */
function ActiveFilterChips({
  q,
  tag,
  unfiled,
  coverageUnfiled,
  validKind,
  linkWith,
}: {
  q: string;
  tag: string;
  unfiled: boolean;
  coverageUnfiled: boolean;
  validKind: string;
  linkWith: (patch: Record<string, string | undefined>) => string;
}) {
  const chip =
    "inline-flex items-center gap-1 rounded border border-foreground/12 bg-muted/40 px-1.5 py-0.5";
  return (
    <>
      {q ? (
        <span className={chip}>
          搜索「{q}」
          <Link href={linkWith({ q: undefined, page: undefined })} title="清除搜索">
            <X className="size-2.5 hover:text-foreground" />
          </Link>
        </span>
      ) : null}
      {unfiled ? (
        <span className={chip}>
          无文件夹
          <Link href={linkWith({ folder: undefined, page: undefined })} title="清除无文件夹筛选">
            <X className="size-2.5 hover:text-foreground" />
          </Link>
        </span>
      ) : null}
      {coverageUnfiled ? (
        <span className={chip}>
          未归档
          <Link href={linkWith({ coverage: undefined, page: undefined })} title="清除未归档筛选">
            <X className="size-2.5 hover:text-foreground" />
          </Link>
        </span>
      ) : null}
      {tag ? (
        <span className={chip}>
          #{tag}
          <Link href={linkWith({ tag: undefined, page: undefined })} title="清除标签">
            <X className="size-2.5 hover:text-foreground" />
          </Link>
        </span>
      ) : null}
      {validKind ? (
        <span className={chip}>
          {docKindLabel(validKind)}
          <Link href={linkWith({ kind: undefined, page: undefined })} title="清除类型">
            <X className="size-2.5 hover:text-foreground" />
          </Link>
        </span>
      ) : null}
    </>
  );
}

function DocSection({
  title,
  hint,
  className,
  children,
}: {
  title: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={className}>
      <div className="flex items-baseline justify-between">
        <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
      </div>
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  );
}
