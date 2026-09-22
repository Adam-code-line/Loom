import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Layers, Sparkles } from "lucide-react";

import { prisma } from "@/lib/db";
import { parseBlockNodes } from "@/lib/db-mappers";
import { SharedArtifact } from "@/components/share/SharedArtifact";

/**
 * 公开分享页 /p/[shareId]
 *
 * 只读、无需登录、服务端渲染（见 SharedArtifact 的说明）。
 * 内容来自发布时冻结的 Snapshot，因此作者之后继续编辑工作台不会影响这里。
 *
 * 渲染策略：`dynamic = "force-dynamic"` 而不是静态生成。
 * 因为浏览量要实时累加，而且 SQLite 本地文件在构建期可能还不存在，
 * 静态生成会在 build 阶段就把页面固化下来，之后发布新内容也不会更新。
 */
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ shareId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { shareId } = await params;
  const snapshot = await prisma.snapshot.findUnique({
    where: { shareId },
    select: { title: true, description: true },
  });

  if (!snapshot) return { title: "分享不存在 · Loom" };

  return {
    title: `${snapshot.title} · Loom`,
    description: snapshot.description || `用 Loom 生成的页面：${snapshot.title}`,
    openGraph: {
      title: snapshot.title,
      description: snapshot.description || undefined,
      type: "website",
    },
  };
}

export default async function SharePage({ params }: Props) {
  const { shareId } = await params;

  const snapshot = await prisma.snapshot.findUnique({ where: { shareId } });
  if (!snapshot) notFound();

  // 浏览量在页面侧累加（而不是读接口），这样"浏览量"就等于真实的页面打开次数。
  // 失败不影响展示：这是尽力而为的统计。
  try {
    await prisma.snapshot.update({
      where: { shareId },
      data: { views: { increment: 1 } },
    });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[loom] 浏览量累加失败：", e);
  }

  const blocks = parseBlockNodes(snapshot.blocks);

  return (
    <div className="relative min-h-screen bg-transparent">
      {/* 顶部细导航：分享页的首要目的是"看内容"，导航只留一条不会干扰的细条 */}
      <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08]">
        <div className="mx-auto flex h-12 max-w-6xl items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-brand text-brand-foreground">
              <Layers className="size-3" />
            </span>
            <span className="truncate text-sm font-medium text-foreground">
              {snapshot.title}
            </span>
          </div>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {snapshot.views + 1} 次浏览
          </span>
        </div>
      </header>

      <main>
        <SharedArtifact blocks={blocks} themeId={snapshot.themeId} />
      </main>

      {/* 右下角悬浮入口：给访客一条"我也能做一个"的路径，
          这是分享页存在的第二重目的——它是产品最好的落地页。 */}
      <Link
        href="/"
        className="group fixed bottom-6 right-6 z-40 inline-flex items-center gap-2 rounded-full bg-brand px-4 py-2.5 text-sm font-medium text-brand-foreground shadow-panel-lg transition hover:-translate-y-0.5 hover:opacity-95"
      >
        <Sparkles className="size-4" />
        自己做一个
      </Link>
    </div>
  );
}
