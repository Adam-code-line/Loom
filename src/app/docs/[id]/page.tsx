import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, FileText, Images, MessagesSquare } from "lucide-react";

import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { ReaderFrame } from "@/components/knowledge/ReaderFrame";
import { AppShell } from "@/components/layout/AppShell";
import { ChunkFocus } from "@/components/docs/ChunkFocus";
import { DocAgentActions } from "@/components/docs/DocAgentActions";
import { DocEditor } from "@/components/docs/DocEditor";
import { DocMetaCard } from "@/components/docs/DocMetaCard";
import { DocMoreMenu } from "@/components/docs/DocMoreMenu";
import { DocProposalStrip } from "@/components/docs/DocProposalStrip";
import { DocSemanticsPanel } from "@/components/docs/DocSemanticsPanel";
import { DocShare } from "@/components/docs/DocShare";
import { DocTeamShare } from "@/components/docs/DocTeamShare";
import { DocTitle } from "@/components/docs/DocTitle";
import { RelatedDocs } from "@/components/docs/RelatedDocs";
import { Backlinks } from "@/components/docs/Backlinks";
import { WikiLinkProvider } from "@/components/wiki/WikiLinkProvider";
import { MergeTopicDialog, UnmergeButton } from "@/components/wiki/MergeTopicDialog";
import { IndexCoverStrip } from "@/components/wiki/IndexCoverStrip";
import { WikiIndexChildren } from "@/components/wiki/WikiIndexChildren";
import { TopicSources } from "@/components/wiki/TopicContext";
import { DocAdjudicationStrip } from "@/components/wiki/AdjudicationEntry";
import { loadDocPendingAdjudications } from "@/lib/wiki/adjudication-load";
import { prisma } from "@/lib/db";
import { docVisibleWhere, effectiveDocRole, loadVisibility } from "@/lib/documents/access";
import { loadBacklinks } from "@/lib/documents/backlinks";
import { locateDocChunk } from "@/lib/documents/chunk-locate";
import { isIndexDoc, isTopicDoc } from "@/lib/documents/taxonomy";
import {
  loadFolderReaderNav,
  loadReaderTree,
  type ReaderNav,
} from "@/lib/documents/reader-nav";
import { buildDocBreadcrumb } from "@/lib/documents/breadcrumb";
import { redirectToLogin, publicOrigin, sessionUser } from "@/lib/session";
import { toDoc } from "@/lib/db-mappers";
import {
  loadDocumentImageCount,
  loadGalleryPage,
  loadGalleryStats,
} from "@/lib/media/gallery";
import { isIndexSnapshotDoc } from "@/lib/wiki/index-tree";

/**
 * 文档页 /docs/[id]（P1：可写）
 *
 * RSC 直查一条记录：首屏 HTML 里就带正文，不先闪一帧骨架屏。
 * 正文交给客户端的 `DocEditor`——它依赖扩展注册表（块渲染器），
 * 而且要维护"改了没存"的状态，只能在客户端。
 *
 * 页面本身不再显示块数：首屏算出来的数字在第一次编辑后就会说谎。
 * 块数改由 `DocEditor` 从当前内容实时数（它本来就解析过一次）。
 *
 * 查不到时给一个能看懂的出口而不是 404：用户常在"删掉后按后退"时撞上这一页。
 */
export const dynamic = "force-dynamic";

/**
 * 外部原文的展示信息：用域名做链接文案（比「外部原文」更易辨认与点击），
 * 只放行 http/https，避免把历史脏数据渲染成可点击的危险协议链接。
 */
function externalSourceMeta(sourceType: string, sourceUrl: string) {
  const fallback = sourceType === "rss" ? "RSS 原文" : "外部原文";
  try {
    const parsed = new URL(sourceUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.replace(/^www\./i, "");
    return {
      label: host || fallback,
      href: sourceUrl,
      title: `打开原文：${sourceUrl}`,
      external: true,
    };
  } catch {
    return null;
  }
}

export default async function DocPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  /** A3 引用到片段：`?chunk=<seq>` 从对话里的来源卡片跳进来。 */
  searchParams: Promise<{ chunk?: string | string[] }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  // 可见性过滤（团队协作 §四）：别人的文档按"不存在"处理——共享给我的可见。
  // 会话失效（cookie 过期 / 换库后的旧 cookie）→ 送登录页而非 404，保证可恢复。
  const user = await sessionUser();
  if (!user) return redirectToLogin(`/docs/${id}`);
  const vis = await loadVisibility(user.id);
  const row = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis) },
  });

  if (!row) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center">
        <FileText className="size-5 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">
          没有找到这份文档，它可能已经被删除。
        </p>
        <Link
          href="/docs/all"
          className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background transition hover:opacity-90"
        >
          <ArrowLeft className="size-3.5" />
          回到全部文档
        </Link>
      </div>
    );
  }

  const doc = toDoc(row);
  // 被并页 = 重定向页（合并方案 §4.5）：正文 / 版本 / 评论都留在原 id 上，
  // 但阅读入口统一跳到 canonical，避免「已合并的空壳页」被继续浏览与编辑。
  // 必须用 publicOrigin 拼绝对地址（request-origin 守卫：相对 redirect 会被补成内网）。
  if (row.mergedIntoDocId) redirect(`${await publicOrigin()}/docs/${row.mergedIntoDocId}`);
  // 「本文 N 张图」入口：只看这篇文档附图（权限已在上面过；空结果值为 0 不渲染）。
  const imageCount = await loadDocumentImageCount(doc.id);
  // 引用片段（A3）：seq 按当前正文重算（切分确定性）。文档改过 / seq 不合法
  // 时返回 null——只展示引用条是不行的（没有原文可高亮），宁可不渲染。
  const rawChunkSeq = Array.isArray(query.chunk) ? query.chunk[0] : query.chunk;
  const focusChunk =
    rawChunkSeq === undefined ? null : locateDocChunk(doc.content, Number(rawChunkSeq));
  const isOwner = row.ownerId === user.id;
  // 有效角色（P1 角色收敛）：决定页面渲染哪些写控件。**只管 UI**——服务端
  // 各写路由的 edit/owner 闸不依赖它（藏按钮不算权限，§七末行）。
  // canEdit = owner 或 edit 档接收者（PATCH 的闸门口径）。
  const role = await effectiveDocRole(await loadVisibility(user.id), doc.id, row.ownerId);
  const canEdit = role === "owner" || role === "edit";
  // 评论能力（§5.1）：comment 档及以上（owner/edit 天然包含）；view 只能看评论流。
  const canComment = role === "owner" || role === "edit" || role === "comment";

  // 来源会话用来显示一个标题：sourceConversationId 不是外键，
  // 会话被删了这条链接指向的页面会自己给"会话不存在"，这里不做额外判断。
  // 闭环说明：文档 → 会话的跳转入口有两处——页头「回到对话」按钮（显式）
  // 与标题下元信息行的"来源：xxx"（低调）；草稿与正式文档共用本页。
  // **仅 owner 渲染、仅 owner 查标题**（团队协作 P0 修正）：对话始终私有
  // （方案 §3.2），接收者开 /c/<来源id> 必然"会话不存在"——入口跟着权限走；
  // 会话标题对接收者也不可查（泄漏 owner 私有会话的标题）。
  const source =
    doc.sourceConversationId && isOwner
      ? await prisma.conversation.findUnique({
          where: { id: doc.sourceConversationId },
          select: { id: true, title: true },
        })
      : null;

  // 双链（P3）：标题 → id 映射给渲染层（[[ ]] 变内部链接），标题清单给
  // DocEditor 的 [[ 输入补全。按 owner 的库解析（理由见上）；上限 500
  // 与图谱同口径——个人库规模，再多分页也不影响双链正确性。
  const linkTargets = await prisma.document.findMany({
    where: { ownerId: row.ownerId },
    select: { id: true, title: true },
    orderBy: { updatedAt: "desc" },
    take: 500,
  });
  const wikiLinkMap = Object.fromEntries(linkTargets.map((d) => [d.title, d.id]));

  // 本页的待签收提案（A2）：只查"我做任务、目标是这篇"的 pending 行——
  // 提案的签收权属于任务发起人（agentProposal.ownerId）。
  const docProposals = await prisma.agentProposal.findMany({
    where: { ownerId: user.id, targetDocId: id, status: "pending" },
    orderBy: { createdAt: "asc" },
    take: 10,
    select: { id: true, kind: true, rationale: true },
  });

  // 本页自身的「待确认」/ 行内待确认标记（F2 入口）：草稿不进待裁决清单。
  const docAdjudications = doc.inbox
    ? []
    : await loadDocPendingAdjudications(user.id, {
        id: doc.id,
        title: doc.title,
        content: doc.content,
      });

  // 已并入本页的主题页（合并方案 §4.5）：给 owner 一个可撤销的入口。
  const mergedChildren =
    isTopicDoc(row) && !row.inbox && row.ownerId === user.id
      ? await prisma.document.findMany({
          where: { ownerId: row.ownerId, mergedIntoDocId: row.id },
          orderBy: { updatedAt: "desc" },
          take: 20,
          select: { id: true, title: true },
        })
      : [];

  // 元信息带的内容（标题下方一次给全）：状态、类型、来源、标签与所属主题。
  // 「草稿」属于**状态**而不是类型，由 DocMetaCard 单独一行展示；这里只描述内容形态。
  const kindLabel = isTopicDoc(row)
    ? "主题页"
    : isIndexDoc(row)
      ? "索引页"
      : doc.sourceType === "rss"
        ? "RSS 订阅"
        : doc.sourceType === "clip"
          ? "网页剪藏"
          : "文档";
  const sourceMeta =
    doc.sourceConversationId && isOwner
      ? {
          label: source?.title ?? "一段对话",
          href: `/c/${doc.sourceConversationId}`,
          title: "回到来源对话（内容已断开，之后的改动不会同步）",
          external: false,
        }
      : doc.sourceType && doc.sourceUrl
        ? externalSourceMeta(doc.sourceType, doc.sourceUrl)
        : null;

  // 阅读镜头：所有文档（主题页 / 索引页 / 普通文档 / 草稿）共用统一索引树。
  // - 主题页定位到「索引 → … → 主题」；
  // - 普通文档按树的来源展开位置定位到「索引 → … → 主题 → 文档」；
  // - 索引页展示整棵树并高亮当前索引；
  // - 都不命中（或共享文档）回退到同目录列表，保证左栏永远有内容。
  const readerTree = isOwner ? await loadReaderTree(user.id, doc.id) : null;

  // 分区图片带（P3）：只给正式索引页，4 张拼贴 + 独立计数；
  // 点击进画廊带 `inbox=formal`，保证"这里 N 张"与"点进去 N 张"一致。
  const indexGallery =
    !doc.inbox && readerTree?.currentIndex && !isIndexSnapshotDoc(row)
      ? await (async () => {
          const scope = { viewer: vis, includeDrafts: false, indexRootId: doc.id };
          const [page, stats] = await Promise.all([
            loadGalleryPage(scope, { take: 4 }),
            loadGalleryStats(scope),
          ]);
          return { images: page.images, total: stats.total };
        })()
      : null;

  let readerNav: ReaderNav;
  if (!isOwner) {
    readerNav = { items: [] };
  } else if (readerTree && !readerTree.unfiled) {
    // 已在知识树里定位：左栏用层级树，不再拉同目录列表。
    readerNav = { items: [] };
  } else {
    readerNav = await loadFolderReaderNav(user.id, doc.id, row.folderId);
  }

  // 关系 Tab 的「链入此页」与正文底部反链区共用一套取数口径。
  if (!doc.inbox) {
    const backlinks = await loadBacklinks(user.id, doc.id, 5);
    readerNav.backlinks = backlinks.map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
  }

  // 面包屑跟着统一索引树走：索引可嵌套，逐级显示「索引 → 主题 → 文档」；
  // 未归入索引时用「全部文档 / 草稿 / 完整索引」作为虚拟父级，且必须排在
  // 主题之前，避免主题页 → 子文档页之间出现「全部文档 / 主题」顺序置换。
  const breadcrumbTrail = buildDocBreadcrumb({
    indexTrail: readerTree?.currentIndexTrail ?? [],
    topic:
      readerTree?.currentTopicId && readerTree.currentTopicTitle
        ? { id: readerTree.currentTopicId, title: readerTree.currentTopicTitle }
        : null,
    currentDocId: doc.id,
    currentDocTitle: doc.title,
    isIndex: isIndexDoc(row),
    inbox: doc.inbox,
  });

  /**
   * 元信息卡两种落点，同一份数据：
   *   - <xl：标题下的信息带（那里没有右栏）；
   *   - xl：右栏（`railInfo`），标题到正文这一整排因此可以收窄到与正文同宽。
   */
  const metaCard = (variant: "band" | "rail") => (
    <>
      <DocMetaCard
        docId={doc.id}
        updatedAt={doc.updatedAt}
        tags={doc.tags}
        viewer={vis}
        kindLabel={kindLabel}
        source={sourceMeta}
        showTopics={!doc.inbox}
        inbox={doc.inbox}
        isOwner={isOwner}
        variant={variant}
      />
      {/* 文档附图入口（图片画廊 P1）：只出现在 xl 右栏，避免与正文信息重复占位。 */}
      {variant === "rail" && imageCount > 0 ? (
        <Link
          href={`/docs/gallery?doc=${doc.id}`}
          className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-foreground/10 bg-card px-2.5 py-2 text-xs text-foreground transition hover:border-foreground/25"
        >
          <span className="flex items-center gap-1.5">
            <Images className="size-3.5 text-muted-foreground" aria-hidden />
            本文 {imageCount} 张图
          </span>
          <span className="text-3xs text-muted-foreground">去画廊</span>
        </Link>
      ) : null}
    </>
  );

  const content = (
    <>
      {/* 阅读列统一右边界（xl 预留 18rem 右页边）：标题 / 语义面板 / 元信息 /
          提案 / Agent 动作与工具条、正文同宽，不再出现"上宽下窄"的台阶。
          右页边由 DocEditor 的右栏接管（评论或本页信息）。 */}
      <div className="xl:pr-72">
        <DocTitle id={doc.id} title={doc.title} readOnly={!canEdit} />

        {/* 引用片段（A3）：从对话来源卡片带 ?chunk= 进来时，先给出被引用的原文，
            再尝试在正文里高亮定位；定位失败不影响阅读。 */}
        {focusChunk ? <ChunkFocus seq={focusChunk.seq} quote={focusChunk.quote} /> : null}

        {/* AI 语义面板（P0）：摘要 / 类型。标签由 AI 自动采用，不在这里确认。
            owner-only：摘要/类型是整理字段，重生成接口本身也只认 owner。 */}
        {doc.semantics && !doc.inbox ? (
          <DocSemanticsPanel
            id={doc.id}
            semantics={doc.semantics}
            inbox={doc.inbox}
            isOwner={isOwner}
          />
        ) : null}

        <div className="xl:hidden">{metaCard("band")}</div>

        {/* 待签收提案（A2）：AI 想改这篇哪里，就地签收；diff 预览在任务台。 */}
        <DocProposalStrip proposals={docProposals} />

        {/* 内联 Agent（B3）：在阅读上下文里带着指令去对话（P1 派发入口收敛，产出仍是提案）。 */}
        {canEdit ? <DocAgentActions docId={doc.id} docTitle={doc.title} /> : null}

        {/* 待裁决入口（F2）：本页有「待确认」/ 行内待确认标记时提示，不自动改正文。 */}
        {docAdjudications.length > 0 ? (
          <DocAdjudicationStrip
            count={docAdjudications.length}
            href={`/docs/wiki/adjudications?doc=${encodeURIComponent(doc.id)}`}
          />
        ) : null}

        {/* 索引页正文外目录（§八）：直接子索引 / 直属主题来自统一树，
            不解析正文、不覆盖正文；非索引页不渲染。
            全局《知识库索引》的正文本身就是完整目录，这里跳过避免重复。
            空索引由组件渲染空状态与维护入口（P3 空状态与引导）。 */}
        {!doc.inbox && readerTree?.currentIndex && !isIndexSnapshotDoc(row) ? (
          <>
            {indexGallery ? (
              <IndexCoverStrip
                indexId={doc.id}
                images={indexGallery.images}
                total={indexGallery.total}
              />
            ) : null}
            <WikiIndexChildren node={readerTree.currentIndex} isOwner={isOwner} />
          </>
        ) : null}
      </div>

      <div className="mt-8">
        <WikiLinkProvider map={wikiLinkMap}>
          <DocEditor
            docId={doc.id}
            initialContent={doc.content}
            initialUpdatedAt={doc.updatedAt}
            readOnly={!canEdit}
            canComment={canComment}
            canViewComments
            linkTargets={canEdit ? linkTargets : undefined}
            railInfo={metaCard("rail")}
          />
        </WikiLinkProvider>
      </div>

      <div className="xl:pr-72">
        {/* 主题页来源区（P2）：浓缩结论下钻到依据。 */}
        {!doc.inbox && isTopicDoc(row) ? (
          <TopicSources
            docId={doc.id}
            sourceDocIds={row.sourceDocIds}
            autoSourceDocIds={row.autoSourceDocIds}
            viewer={vis}
            canUndo={isOwner}
          />
        ) : null}

        {/* 已并入的页面（合并方案 §4.5）：保留重定向页的正文 / 版本，可一键撤销。 */}
        {mergedChildren.length > 0 ? (
          <section className="mt-6 rounded-xl border border-foreground/10 bg-card px-3 py-2.5">
            <h3 className="text-xs font-medium text-foreground">
              已并入的页面（{mergedChildren.length}）
            </h3>
            <p className="mt-0.5 text-3xs leading-relaxed text-muted-foreground">
              这些页面的正文已合入本篇并通过重定向指向这里；撤销会用合并前的版本恢复。
            </p>
            <ul className="mt-2 space-y-1.5">
              {mergedChildren.map((child) => (
                <li key={child.id} className="flex flex-wrap items-center justify-between gap-2">
                  <Link
                    href={`/docs/${child.id}`}
                    className="min-w-0 truncate text-2xs text-muted-foreground transition hover:text-brand"
                  >
                    {child.title}
                  </Link>
                  <UnmergeButton docId={child.id} title={child.title} />
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* 相关文档（P1 §4.5）：语义近邻推荐，导航层的"关联"。空/失败静默收起。
            阅读左栏「关系」直接锚到这里。 */}
        {!doc.inbox ? (
          <div id="related-docs" className="mt-12 scroll-mt-24">
            <RelatedDocs id={doc.id} />
          </div>
        ) : null}

        {/* 反链区（P3）：谁的双链指向这里。RSC 内联直查、可见性过闸，
            空列表静默收起。草稿不显示（同 RelatedDocs 口径）。 */}
        {!doc.inbox ? (
          <div id="backlinks" className="mt-12 scroll-mt-24">
            <Backlinks id={doc.id} viewerId={user.id} />
          </div>
        ) : null}
      </div>
    </>
  );

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={breadcrumbTrail}
        meta={
          <>
            {doc.inbox ? (
              <span className="shrink-0 rounded border border-foreground/12 bg-muted/60 px-1.5 py-0.5 text-3xs text-muted-foreground">
                草稿
              </span>
            ) : null}
            {doc.pinned ? <span className="shrink-0 text-3xs text-brand">置顶</span> : null}
          </>
        }
        actions={
          <>
            {/* 回到对话是文档页的高频动作，单独成键（不收进菜单）；
                其余低频动作收进两个弹出菜单（DocShare / DocTeamShare / DocMoreMenu）。
                仅 owner：接收者没有来源会话的访问权（对话私有），入口不渲染。 */}
            {doc.sourceConversationId && isOwner ? (
              <Link
                href={`/c/${doc.sourceConversationId}`}
                title={
                  source
                    ? `回到来源对话「${source.title}」（文档是当时的副本，对话之后的改动不会同步）`
                    : "回到来源对话（会话可能已被删除）"
                }
                className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground"
              >
                <MessagesSquare className="size-3" />
                回到对话
              </Link>
            ) : null}
            {/* 公开链接发布 = 写动作（edit 档）：view/comment 接收者不渲染（P1 收敛）。 */}
            {canEdit ? <DocShare id={doc.id} shareId={doc.shareId} /> : null}
            {/* 主题页合并（合并方案 §4.5）：合并是正文变更，仅 owner、仅正式主题页。 */}
            {isOwner && !doc.inbox && isTopicDoc(row) ? (
              <MergeTopicDialog fromId={doc.id} fromTitle={doc.title} />
            ) : null}
            {/* 成员/团队授权（团队协作 §七）：仅 owner 渲染；接收者看到的是
                「与我共享」入口，授权管理面不随文档角色下发。 */}
            <DocTeamShare id={doc.id} isOwner={row.ownerId === user.id} />
            <DocMoreMenu
              id={doc.id}
              inbox={doc.inbox}
              title={doc.title}
              pinned={doc.pinned}
              isOwner={isOwner}
            />
          </>
        }
      />

      <ReaderFrame docId={doc.id} nav={readerNav} tree={readerTree ?? undefined}>
        {content}
      </ReaderFrame>
    </AppShell>
  );
}
