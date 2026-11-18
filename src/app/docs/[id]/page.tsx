import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, FileText, MessagesSquare } from "lucide-react";

import { ActivityBell } from "@/components/docs/ActivityBell";
import { UserMenu } from "@/components/auth/UserMenu";
import { DocEditor } from "@/components/docs/DocEditor";
import { DocMoreMenu } from "@/components/docs/DocMoreMenu";
import { DocSemanticsPanel } from "@/components/docs/DocSemanticsPanel";
import { DocShare } from "@/components/docs/DocShare";
import { DocTeamShare } from "@/components/docs/DocTeamShare";
import { DocTitle } from "@/components/docs/DocTitle";
import { RelatedDocs } from "@/components/docs/RelatedDocs";
import { TagEditor } from "@/components/docs/TagEditor";
import { prisma } from "@/lib/db";
import { docVisibleWhere, effectiveDocRole, loadVisibility } from "@/lib/documents/access";
import { sessionUser } from "@/lib/session";
import { toDoc } from "@/lib/db-mappers";
import { formatRelativeTime } from "@/lib/format";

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
          href="/docs"
          className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background transition hover:opacity-90"
        >
          <ArrowLeft className="size-3.5" />
          回到文档列表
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

  return (
    <div className="min-h-screen bg-transparent">
      <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08] print:hidden">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href="/docs"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-foreground/12 bg-card text-muted-foreground transition hover:text-foreground"
              title="回到文档列表"
            >
              <ArrowLeft className="size-3.5" />
            </Link>
            <span className="truncate text-sm font-medium text-foreground">文档</span>
            {doc.inbox ? (
              <span className="shrink-0 rounded border border-foreground/12 bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                草稿
              </span>
            ) : null}
            {doc.pinned ? (
              <span className="shrink-0 text-[10px] text-brand">置顶</span>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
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
                className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground"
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
            <UserMenu />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-10">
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

        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <span>更新于 {formatRelativeTime(doc.updatedAt)}</span>
          <span aria-hidden>·</span>
          <TagEditor id={doc.id} tags={doc.tags} readOnly={!canEdit} />
          {doc.sourceConversationId && isOwner ? (
            <>
              <span aria-hidden>·</span>
              <span>
                来源：
                <Link
                  href={`/c/${doc.sourceConversationId}`}
                  className="underline decoration-foreground/25 underline-offset-4 transition hover:text-foreground"
                  title="回到来源对话（内容已断开，之后的改动不会同步）"
                >
                  {source?.title ?? "一段对话"}
                </Link>
              </span>
            </>
          ) : null}
        </div>

        <div className="mt-8">
          <DocEditor
            docId={doc.id}
            initialContent={doc.content}
            initialUpdatedAt={doc.updatedAt}
            readOnly={!canEdit}
            canComment={canComment}
            canViewComments
          />
        </div>

        {/* 相关文档（P1 §4.5）：语义近邻推荐，导航层的"关联"。空/失败静默收起。 */}
        {!doc.inbox ? (
          <div className="mt-12">
            <RelatedDocs id={doc.id} />
          </div>
        ) : null}
      </main>
    </div>
  );
}
