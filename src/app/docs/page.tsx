import Link from "next/link";
import { ArrowLeft, FileText, MessageSquare, Search } from "lucide-react";

import { LogoMark } from "@/components/brand/Logo";
import { DocList } from "@/components/docs/DocList";
import { prisma } from "@/lib/db";
import { toDocSummary } from "@/lib/db-mappers";
import type { DocSummary } from "@/lib/documents/types";

/**
 * 文档列表 /docs
 *
 * 整页走 RSC 直读库（和 /projects 同一取舍）：文档列表没有实时性要求，
 * 服务端渲染能让首屏直接出内容，也少一层客户端状态要维护。
 *
 * 搜索走**服务端 contains**（`?q=`）：

 *   - 文档没过百时这是最省事的正确做法，不引入索引、不需要前端建库；
 *   - 代价是全表 ILIKE，文档上千时该换 tsvector（见方案 §4.3），
 *     那时列表的分页也要一起做——所以现在不做分页，`take` 上限足够覆盖。
 *
 * 页内分两组（决策 #1）：**草稿**（inbox，每会话一份）不进主列表，
 * 否则用户点几次「存为文档」就会得到一堆半成品。
 */
export const dynamic = "force-dynamic";

const LIST_LIMIT = 200;

export default async function DocsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const q = ((await searchParams).q ?? "").trim();

  const rows = await prisma.document.findMany({
    where: q
      ? {
          OR: [
            { title: { contains: q, mode: "insensitive" } },
            { content: { contains: q, mode: "insensitive" } },
          ],
        }
      : undefined,
    orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
    take: LIST_LIMIT,
  });

  const docs = rows.map(toDocSummary);
  const drafts = docs.filter((doc) => doc.inbox);
  const formal = docs.filter((doc) => !doc.inbox);

  // 来源会话的标题要单独查：Document.sourceConversationId 刻意不是外键
  // （定稿即断开），所以这里只是"顺手把标题带出来"，查不到就退化成"某段对话"。
  const sourceIds = [
    ...new Set(docs.map((doc) => doc.sourceConversationId).filter(Boolean)),
  ] as string[];
  const sources = sourceIds.length
    ? await prisma.conversation.findMany({
        where: { id: { in: sourceIds } },
        select: { id: true, title: true },
      })
    : [];
  const sourceTitles = new Map(sources.map((row) => [row.id, row.title]));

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
            <span className="text-sm font-medium text-foreground">文档</span>
            <span className="text-xs text-muted-foreground">{docs.length} 份</span>
          </div>

          {/* 搜索用原生 GET 表单：回车即提交，URL 可分享、可后退，不需要客户端状态。
              与侧边栏那种"边打边筛"不同——这里筛的是正文，必须服务端参与。 */}
          <form action="/docs" className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              name="q"
              defaultValue={q}
              placeholder="搜索标题与正文"
              className="w-44 rounded-lg border border-foreground/12 bg-background/60 py-1.5 pl-7 pr-2 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60 sm:w-64"
            />
          </form>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8">
        {q ? (
          <p className="mb-6 text-xs text-muted-foreground">
            搜索「{q}」命中 {docs.length} 份 ·
            <Link href="/docs" className="ml-1 underline decoration-foreground/30 underline-offset-4 hover:text-foreground">
              清除
            </Link>
          </p>
        ) : null}

        {docs.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-foreground/15 p-10 text-center">
            <FileText className="mx-auto size-5 text-muted-foreground" />
            <p className="mt-3 text-sm text-muted-foreground">
              {q ? (
                "没有匹配的文档"
              ) : (
                <>
                  还没有文档。在对话里对一条回答点
                  <span className="mx-1 rounded border border-foreground/12 bg-card px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                    存为文档
                  </span>
                  ，它就会出现在这里。
                </>
              )}
            </p>
            {!q ? (
              <Link
                href="/c/new"
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background transition hover:opacity-90"
              >
                <MessageSquare className="size-3.5" />
                去对话
              </Link>
            ) : null}
          </div>
        ) : null}

        {drafts.length > 0 ? (
          <DocSection
            title="草稿"
            hint="每个会话一份，继续存会追加到同一份"
            docs={drafts}
            sourceTitles={sourceTitles}
          />
        ) : null}

        {formal.length > 0 ? (
          <DocSection
            title="文档"
            hint={drafts.length > 0 ? undefined : "从对话里定稿出来的稿子"}
            docs={formal}
            sourceTitles={sourceTitles}
            className={drafts.length > 0 ? "mt-12" : undefined}
          />
        ) : null}
      </main>
    </div>
  );
}

function DocSection({
  title,
  hint,
  docs,
  sourceTitles,
  className,
}: {
  title: string;
  hint?: string;
  docs: DocSummary[];
  sourceTitles: Map<string, string>;
  className?: string;
}) {
  return (
    <section className={className}>
      <div className="flex items-baseline justify-between">
        <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
        <span className="text-xs text-muted-foreground">{docs.length} 份</span>
      </div>
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}

      <div className="mt-4">
        <DocList docs={docs} sourceTitles={sourceTitles} />
      </div>
    </section>
  );
}
