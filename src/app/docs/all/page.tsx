import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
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
  loadRecentTopics,
  loadSharedDocs,
  loadSourceTitles,
  loadTagFacets,
} from "@/lib/documents/list";
import { DOC_KINDS, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { sessionUser } from "@/lib/session";
import { ActivityBell } from "@/components/docs/ActivityBell";
import { AppShell } from "@/components/layout/AppShell";
import { buildTree, descendantIds, flattenTree, folderPath } from "@/lib/documents/folders";
import { WikiImportButton } from "@/components/wiki/WikiImport";
import { WikiClipButton } from "@/components/wiki/WikiClip";
import { loadKnowledgeBadges } from "@/lib/wiki/load";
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
 */
export const dynamic = "force-dynamic";

const PAGE_SIZE = 20;
/** 草稿区最多几条：它天然只有"每个会话一份"，20 条足够覆盖真实使用。 */
const DRAFT_LIMIT = 20;

/** 编译知识两类（智库实施方案 任务 0.1）：快捷筛选 chips 的取值与文案。 */
const KIND_CHIPS: Array<[string, string]> = [
  ["index", "索引页"],
  [TOPIC_DOC_KIND, "主题页"],
];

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
  }>;
}) {
  const params = await searchParams;
  const q = (params.q ?? "").trim();
  const tag = (params.tag ?? "").trim().toLowerCase();
  const folder = (params.folder ?? "").trim();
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
    if (page > 1) next.set("page", String(page));
    const nextQuery = next.toString();
    redirect(`/login?next=${encodeURIComponent(`/docs/all${nextQuery ? `?${nextQuery}` : ""}`)}`);
  }

  const [folderRows, badges, vis] = await Promise.all([
    prisma.folder.findMany({
      where: { ownerId: user.id },
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, parentId: true, order: true },
    }),
    loadKnowledgeBadges(user.id),
    // 「与我共享」（团队协作 §3.2/§七）：谓词反查，接收者侧不落库任何东西。
    loadVisibility(user.id),
  ]);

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

  const showDrafts = !activeFolder && !tag && !validKind && page === 1;
  const skip = (page - 1) * PAGE_SIZE;
  const sortRelevance = params.sort === "relevance";

  // 目录 / 标签 / 类型进共享读模型：页面不再自己拼草稿状态过滤与计数口径。
  const scope = {
    ownerId: user.id,
    folderIds,
    tag: tag || undefined,
    docKind: validKind || undefined,
  };

  const [published, draftList, folderCounts, kindCounts, tags, sharedDocs, recentTopics] =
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
      loadTagFacets(user.id),
      loadSharedDocs(vis, 20),
      loadRecentTopics(user.id, 3),
    ]);

  const docs = published.docs;
  const publishedTotal = published.total;
  const hitChunks = published.chunks;
  const drafts = draftList.docs;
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

  // 非检索态按更新时间重排后再按天分组（pin 只作为徽标，不把旧文档顶到最前）；
  // 检索态保留服务端排序（相关度时尤其不能重排）。
  const orderedDocs = q ? docs : [...docs].sort((a, b) => b.updatedAt - a.updatedAt);
  const groupedByDay = !q || !sortRelevance;

  // 来源会话标题：sourceConversationId 不是外键（定稿即断开），单独查一次。
  const allDocs = [...drafts, ...docs];
  const sourceIds = [
    ...new Set(allDocs.map((doc) => doc.sourceConversationId).filter(Boolean)),
  ] as string[];
  const sourceTitles = await loadSourceTitles(sourceIds);

  const breadcrumb = activeFolder ? folderPath(folderRows, activeFolder) : [];
  const totalPages = Math.max(1, Math.ceil(publishedTotal / PAGE_SIZE));

  const linkWith = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    const merged = {
      q,
      folder: activeFolder,
      tag,
      kind: validKind,
      page: String(page),
      sort: sortRelevance ? "relevance" : undefined,
      view: view === "list" ? "list" : undefined,
      ...patch,
    };
    for (const [key, value] of Object.entries(merged)) {
      if (value) next.set(key, value);
    }
    const query = next.toString();
    return query ? `/docs/all?${query}` : "/docs/all";
  };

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
              {activeFolder ? <input type="hidden" name="folder" value={activeFolder} /> : null}
              {tag ? <input type="hidden" name="tag" value={tag} /> : null}
              {validKind ? <input type="hidden" name="kind" value={validKind} /> : null}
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
            <ActivityBell />
          </>
        }
      />

      <KnowledgeShell
        sidebar={
          <KnowledgeSidebar
            view="docs"
            badges={badges}
            context={
              <FolderTree
                folders={folderItems}
                counts={folderCounts}
                totals={totals}
                total={publishedTotal}
                activeId={activeFolder || undefined}
                q={q || undefined}
              />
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
            {q || tag || activeFolder || validKind ? (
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
                {q ? (
                  <span className="inline-flex items-center gap-1 rounded border border-foreground/12 bg-muted/40 px-1.5 py-0.5">
                    搜索「{q}」
                    <Link href={linkWith({ q: undefined, page: undefined })} title="清除搜索">
                      <X className="size-2.5 hover:text-foreground" />
                    </Link>
                  </span>
                ) : null}
                {tag ? (
                  <span className="inline-flex items-center gap-1 rounded border border-foreground/12 bg-muted/40 px-1.5 py-0.5">
                    #{tag}
                    <Link href={linkWith({ tag: undefined, page: undefined })} title="清除标签">
                      <X className="size-2.5 hover:text-foreground" />
                    </Link>
                  </span>
                ) : null}
                {validKind ? (
                  <span className="inline-flex items-center gap-1 rounded border border-foreground/12 bg-muted/40 px-1.5 py-0.5">
                    {validKind === "index" ? "索引页" : validKind === "synthesis" ? "主题页" : validKind}
                    <Link href={linkWith({ kind: undefined, page: undefined })} title="清除类型">
                      <X className="size-2.5 hover:text-foreground" />
                    </Link>
                  </span>
                ) : null}
                <span>
                  命中 {publishedTotal} 份{draftCount > 0 ? `，另有 ${draftCount} 份草稿` : ""}
                </span>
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

            {/* 编译知识快捷筛选 + 网格/列表切换。行常驻：没编过知识时 chips 自隐藏；
                视图切换（文档 / Wiki / 图谱）在上方 tab 条。 */}
            <div className="mb-5 flex flex-wrap items-center justify-between gap-2 print:hidden">
              <div className="flex flex-wrap items-center gap-1.5">
                {KIND_CHIPS.map(([value, label]) => {
                  const count = kindCounts.get(value) ?? 0;
                  if (count <= 0) return null;
                  const active = validKind === value;
                  return (
                    <Link
                      key={value}
                      href={linkWith({ kind: active ? undefined : value, page: undefined })}
                      className={`rounded border px-1.5 py-0.5 text-3xs transition ${
                        active
                          ? "border-brand/40 bg-brand/10 text-brand"
                          : "border-foreground/12 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground"
                      }`}
                    >
                      {label}
                      <span className="ml-1 tabular-nums opacity-60">{count}</span>
                    </Link>
                  );
                })}
              </div>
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
                <p className="mt-3 text-sm text-muted-foreground">
                  {q || tag || activeFolder || validKind ? (
                    "这个范围内没有文档"
                  ) : (
                    <>
                      还没有文档。在对话里对一条回答点
                      <span className="mx-1 rounded border border-foreground/12 bg-card px-1.5 py-0.5 font-mono text-2xs text-foreground">
                        存为文档
                      </span>
                      ，它就会出现在这里。
                    </>
                  )}
                </p>
                {!q && !tag && !activeFolder && !validKind ? (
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
                title={activeFolder ? "文档" : "全部文档"}
                hint={activeFolder ? undefined : "从对话里定稿出来的稿子 · 按更新日分组"}
              >
                {view === "grid" ? (
                  <DocCardGrid
                    docs={orderedDocs}
                    chunks={hitChunks}
                    groupByDay={groupedByDay}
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
                    groupByDay={groupedByDay}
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
                hint="别人授给你的文档；检索与 AI 上下文注入也会带上它们"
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
