import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, ArrowRight, FileText, MessageSquare, Plus } from "lucide-react";

import { LogoMark } from "@/components/brand/Logo";

import { DocList } from "@/components/docs/DocList";
import { ArtifactGrid } from "@/components/projects/ArtifactGrid";
import { DeleteButton } from "@/components/projects/DeleteButton";
import { prisma } from "@/lib/db";
import { sessionUser } from "@/lib/session";
import { toArtifact, toDocSummary } from "@/lib/db-mappers";
import { conversationKey } from "@/lib/queries/conversation";
import { formatRelativeTime, markdownToPlainText } from "@/lib/format";

/**
 * 项目管理 /projects
 *
 * 把三类产物放在同一页：**对话 → 文档 → 工件**，它们是同一条链路的上下游
 * （对话里定稿出文档、提升出工件），分开放会让用户来回跳。
 *
 * 整页走 RSC 直接读库：这里的数据没有实时性要求（不像工作台里正在编辑的页面），
 * 服务端渲染能让首屏直接出内容，也少一层客户端状态要维护。
 * 需要交互的删除按钮拆成客户端组件。
 */
export const dynamic = "force-dynamic";

/** 文档只展示最近几条，完整列表在 /docs（那里有搜索与草稿分组）。 */
const RECENT_DOCS = 6;

export default async function ProjectsPage() {
  // 归属过滤（上线前准备方案 §1.3）：项目页三类产物都只看自己的。
  // 会话失效 → 送登录页而非 404（可恢复；middleware 只探 cookie 存在性）。
  const user = await sessionUser();
  if (!user) redirect("/login?next=%2Fprojects");

  const [conversations, artifactRows, docRows, docTotal] = await Promise.all([
    prisma.conversation.findMany({
      where: { ownerId: user.id },
      orderBy: { updatedAt: "desc" },
      take: 50,
      include: {
        _count: { select: { messages: true } },
        messages: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    }),
    prisma.artifact.findMany({
      where: { ownerId: user.id },
      orderBy: { updatedAt: "desc" },
      take: 100,
    }),
    prisma.document.findMany({
      where: { ownerId: user.id },
      orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      take: RECENT_DOCS,
    }),
    prisma.document.count({ where: { ownerId: user.id } }),
  ]);

  const artifacts = artifactRows.map(toArtifact);
  const docs = docRows.map(toDocSummary);

  // 来源会话标题：Document.sourceConversationId 不是外键（定稿即断开），单独查一次。
  const sourceIds = [
    ...new Set(docs.map((doc) => doc.sourceConversationId).filter(Boolean)),
  ] as string[];
  const sourceRows = sourceIds.length
    ? await prisma.conversation.findMany({
        where: { id: { in: sourceIds }, ownerId: user.id },
        select: { id: true, title: true },
      })
    : [];
  const sourceTitles = new Map(sourceRows.map((row) => [row.id, row.title]));

  return (
    <div className="min-h-screen bg-transparent">
      <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08]">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex size-7 items-center justify-center rounded-lg border border-foreground/12 bg-card text-muted-foreground transition hover:text-foreground"
              title="回到首页"
            >
              <ArrowLeft className="size-3.5" />
            </Link>
            <LogoMark size={24} />
            <span className="text-sm font-medium text-foreground">我的项目</span>
          </div>
          <Link
            href="/c/new"
            className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background transition hover:opacity-90"
          >
            <Plus className="size-3.5" />
            新对话
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8">
        {/* 对话 */}
        <section>
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              对话
            </h2>
            <span className="text-xs text-muted-foreground">
              {conversations.length} 段
            </span>
          </div>

          {conversations.length === 0 ? (
            <div className="mt-4 rounded-2xl border border-dashed border-foreground/15 p-8 text-center">
              <p className="text-sm text-muted-foreground">
                还没有对话记录。去
                <Link
                  href="/c/new"
                  className="mx-1 font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground"
                >
                  开始一段对话
                </Link>
                ，让 AI 帮你写点东西或生成一个页面。
              </p>
            </div>
          ) : (
            <div className="mt-4 overflow-hidden rounded-2xl border border-foreground/10 bg-card shadow-panel">
              <div className="panel-header-surface border-b border-foreground/[0.07] px-4 py-2 text-xs uppercase tracking-wider text-muted-foreground">
                最近活跃
              </div>
              <ul className="divide-y divide-foreground/[0.07]">
                {conversations.map((conversation) => {
                  const last = conversation.messages[0];
                  return (
                    <li
                      key={conversation.id}
                      className="flex items-center gap-3 px-4 py-3 transition hover:bg-muted/40"
                    >
                      <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-foreground/12 text-muted-foreground">
                        <MessageSquare className="size-3.5" />
                      </span>
                      <Link
                        href={`/c/${conversation.id}`}
                        className="min-w-0 flex-1"
                      >
                        <div className="truncate text-sm font-medium text-foreground">
                          {conversation.title}
                        </div>
                        <div className="mt-0.5 truncate text-xs text-muted-foreground">
                          {last
                            ? markdownToPlainText(last.content, 90)
                            : "（还没有消息）"}
                        </div>
                      </Link>
                      <div className="hidden shrink-0 text-right text-[11px] text-muted-foreground sm:block">
                        <div>{formatRelativeTime(conversation.updatedAt.getTime())}</div>
                        <div>
                          {conversation._count.messages} 条 · {conversation.modelId}
                        </div>
                      </div>
                      <DeleteButton
                        url={`/api/conversations/${conversation.id}`}
                        // 对话是被缓存的资源，删完要把缓存里的那条一起清掉。
                        queryKey={conversationKey(conversation.id)}
                        confirmText={`删除对话「${conversation.title}」？该操作不可撤销。`}
                        label=""
                      />
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>

        {/* 文档：会话定稿出来的稿子。放在对话与工件之间——它是"成品"，
            工件是"从成品里挑出来的块"。 */}
        <section className="mt-12">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">文档</h2>
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">{docTotal} 份</span>
              <Link
                href="/docs"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground transition hover:text-foreground"
              >
                全部文档
                <ArrowRight className="size-3" />
              </Link>
            </div>
          </div>

          {docs.length === 0 ? (
            <div className="mt-4 rounded-2xl border border-dashed border-foreground/15 p-8 text-center">
              <FileText className="mx-auto size-4 text-muted-foreground" />
              <p className="mt-3 text-sm text-muted-foreground">
                还没有文档。在对话里对一条回答点
                <span className="mx-1 rounded border border-foreground/12 bg-card px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                  存为文档
                </span>
                ，它先落到该会话的草稿，再到
                <Link
                  href="/docs"
                  className="mx-1 font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground"
                >
                  文档页
                </Link>
                点「移出草稿」正式化。
              </p>
            </div>
          ) : (
            <>
              <div className="mt-4">
                <DocList docs={docs} sourceTitles={sourceTitles} showDraftBadge />
              </div>
              {docTotal > docs.length ? (
                <p className="mt-2 text-right text-[11px] text-muted-foreground">
                  只显示最近 {docs.length} 份，
                  <Link
                    href="/docs"
                    className="ml-1 underline decoration-foreground/25 underline-offset-4 hover:text-foreground"
                  >
                    查看全部 {docTotal} 份
                  </Link>
                </p>
              ) : null}
            </>
          )}
        </section>

        {/* 工件 */}
        <section className="mt-12">
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              工件
            </h2>
            <span className="text-xs text-muted-foreground">
              {artifacts.length} 个
            </span>
          </div>
          <div className="mt-4">
            <ArtifactGrid initial={artifacts} />
          </div>
        </section>
      </main>
    </div>
  );
}
