import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, FileText, MessagesSquare } from "lucide-react";

import { ActivityBell } from "@/components/docs/ActivityBell";
import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { AppShell } from "@/components/layout/AppShell";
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
import { WikiArticleShell } from "@/components/wiki/WikiArticleShell";
import { TopicSources } from "@/components/wiki/TopicContext";
import { prisma } from "@/lib/db";
import { docVisibleWhere, effectiveDocRole, loadVisibility } from "@/lib/documents/access";
import { sessionUser } from "@/lib/session";
import { toDoc } from "@/lib/db-mappers";
import {
  ALL_SPACE_KEY,
  buildSpaceOptions,
  categoriesForSpace,
  pickCommonPages,
  spaceKeyForCategory,
  topicsForSpace,
} from "@/lib/wiki/navigation";
import { loadTopicIndex } from "@/lib/wiki/load";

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

export default async function DocPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // 可见性过滤（团队协作 §四）：别人的文档按"不存在"处理——共享给我的可见。
  // 会话失效（cookie 过期 / 换库后的旧 cookie）→ 送登录页而非 404，保证可恢复。
  const user = await sessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/docs/${id}`)}`);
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

  // 元信息带的内容（标题下方一次给全）：类型、来源、标签与所属主题。
  const kindLabel = doc.inbox
    ? "草稿"
    : row.docKind === "synthesis"
      ? "主题页"
      : row.docKind === "index"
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
        ? {
            label: doc.sourceType === "rss" ? "RSS 原文" : "外部原文",
            href: doc.sourceUrl,
            title: "打开原文（外部内容，结论以原文为准）",
            external: true,
          }
        : null;

  // synthesis / index 文章套 Wiki 壳：空间 Tab + 左栏常驻；右栏留给编辑器评论旁注，
  // 避免同一侧叠两套栏（方案 §6.6）。note 文档保持原编辑器布局。
  const isWikiDoc = !doc.inbox && (row.docKind === "synthesis" || row.docKind === "index");
  const wikiNav = isWikiDoc ? await loadTopicIndex(user.id) : null;
  const wiki = wikiNav
    ? (() => {
        const topicIndex = wikiNav.index;
        const card = topicIndex.topics.find((item) => item.id === doc.id);
        const space = card ? spaceKeyForCategory(card.categoryKey) : ALL_SPACE_KEY;
        return {
          index: topicIndex,
          spaces: buildSpaceOptions(topicIndex.categories),
          space,
          spaceName: buildSpaceOptions(topicIndex.categories).find((item) => item.key === space)?.name,
          categories: categoriesForSpace(topicIndex.categories, space),
          commonPages: pickCommonPages(
            topicsForSpace(topicIndex.topics, topicIndex.categories, space),
            5,
          ),
          activeCategory: card?.categoryKey,
          indexPages: wikiNav.indexes.map((page) => ({ id: page.id, title: page.title })),
        };
      })()
    : null;

  const content = (
    <>
      <DocTitle id={doc.id} title={doc.title} readOnly={!canEdit} />

      {/* AI 语义面板（P0）：摘要 / 类型 / 建议标签。草稿不生成，不渲染；
          人工修改类动作随 canEdit 收敛（P1）。 */}
      {doc.semantics && !doc.inbox ? (
        <DocSemanticsPanel
          id={doc.id}
          semantics={doc.semantics}
          tags={doc.tags}
          inbox={doc.inbox}
          canEdit={canEdit}
        />
      ) : null}

      <DocMetaCard
        docId={doc.id}
        updatedAt={doc.updatedAt}
        tags={doc.tags}
        canEdit={canEdit}
        viewer={vis}
        kindLabel={kindLabel}
        source={sourceMeta}
        showTopics={!doc.inbox}
      />

      {/* 待签收提案（A2）：AI 想改这篇哪里，就地签收；diff 预览在任务台。 */}
      <DocProposalStrip proposals={docProposals} />

      {/* 内联 Agent（B3）：在阅读上下文里直接体检 / 补链 / 摘要（只派任务，产出仍是提案）。 */}
      {canEdit ? <DocAgentActions docId={doc.id} /> : null}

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
          />
        </WikiLinkProvider>
      </div>

      {/* 主题页来源区（P2）：浓缩结论下钻到依据。 */}
      {!doc.inbox && row.docKind === "synthesis" ? (
        <TopicSources docId={doc.id} sourceDocIds={row.sourceDocIds} viewer={vis} />
      ) : null}

      {/* 相关文档（P1 §4.5）：语义近邻推荐，导航层的"关联"。空/失败静默收起。 */}
      {!doc.inbox ? (
        <div className="mt-12">
          <RelatedDocs id={doc.id} />
        </div>
      ) : null}

      {/* 反链区（P3）：谁的双链指向这里。RSC 内联直查、可见性过闸，
          空列表静默收起。草稿不显示（同 RelatedDocs 口径）。 */}
      {!doc.inbox ? (
        <div className="mt-12">
          <Backlinks id={doc.id} viewerId={user.id} />
        </div>
      ) : null}
    </>
  );

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[
          { label: "知识库", href: "/docs/wiki" },
          wiki?.spaceName
            ? { label: wiki.spaceName }
            : { label: doc.inbox ? "草稿" : "全部文档", href: doc.inbox ? undefined : "/docs/all" },
          { label: doc.title },
        ]}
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
            <ActivityBell />
          </>
        }
      />

      {wiki ? (
        <WikiArticleShell
          spaces={wiki.spaces}
          activeSpace={wiki.space}
          totalTopics={wiki.index.stats.topicCount}
          categories={wiki.categories}
          activeCategory={wiki.activeCategory}
          commonPages={wiki.commonPages}
          indexPages={wiki.indexPages}
          pendingCount={wiki.index.pending.length}
          unfiledCount={wiki.index.stats.unfiledCount}
        >
          {/* xl 起加宽版心：编辑区改成「正文 + 17.5rem 评论旁注栏」两栏后，
              3xl 的正文宽度才留得住；套 Wiki 壳时内容列更宽，仍居中限宽。 */}
          <main className="mx-auto max-w-3xl px-4 py-6 xl:max-w-5xl">{content}</main>
        </WikiArticleShell>
      ) : (
        <main className="mx-auto max-w-3xl px-4 py-10 xl:max-w-5xl">{content}</main>
      )}
    </AppShell>
  );
}
