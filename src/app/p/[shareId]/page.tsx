import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FileText, Layers, Sparkles } from "lucide-react";

import { prisma } from "@/lib/db";
import { parseBlockNodes } from "@/lib/db-mappers";
import { FrozenPrefsSync } from "@/components/share/FrozenPrefsSync";
import { SharedArtifact } from "@/components/share/SharedArtifact";
import { SharedDoc } from "@/components/share/SharedDoc";

/**
 * 公开分享页 /p/[shareId]
 *
 * 只读、无需登录、服务端渲染。内容来自发布时冻结的快照，因此作者之后继续编辑
 * 工作台不会影响这里。
 *
 * 两张快照表共用一条路由（P2 的决定）：先查 `Snapshot`（工件），再查 `DocSnapshot`（文档）。
 * 为什么不分两个路由：shareId 是随机短串，用户不该记得"这个链接是文档还是工件"；
 * 一条路由自己判断，链接才是"一个能打开的东西"。
 *
 * 渲染策略：`dynamic = "force-dynamic"` 而不是静态生成——浏览量要实时累加。
 */
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ shareId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { shareId } = await params;

  const [snapshot, docSnapshot] = await Promise.all([
    prisma.snapshot.findUnique({
      where: { shareId },
      select: { title: true, description: true },
    }),
    prisma.docSnapshot.findUnique({ where: { shareId }, select: { title: true } }),
  ]);

  if (snapshot) {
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

  if (docSnapshot) {
    return {
      title: `${docSnapshot.title} · Loom`,
      description: `用 Loom 写下的一份文档：${docSnapshot.title}`,
      openGraph: { title: docSnapshot.title, type: "article" },
    };
  }

  return { title: "分享不存在 · Loom" };
}

export default async function SharePage({ params }: Props) {
  const { shareId } = await params;

  const [snapshot, docSnapshot] = await Promise.all([
    prisma.snapshot.findUnique({ where: { shareId } }),
    prisma.docSnapshot.findUnique({ where: { shareId } }),
  ]);

  if (!snapshot && !docSnapshot) notFound();

  if (docSnapshot) {
    // 浏览量在页面侧累加（尽力而为，失败不影响展示）。
    let views = docSnapshot.views;
    try {
      const updated = await prisma.docSnapshot.update({
        where: { shareId },
        data: { views: { increment: 1 } },
        select: { views: true },
      });
      views = updated.views;
    } catch {
      // 统计失败不该让分享页 500。
    }

    return (
      <div className="min-h-screen bg-transparent">
        <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08] print:hidden">
          <div className="mx-auto flex h-12 max-w-6xl items-center justify-between gap-3 px-4">
            <div className="flex min-w-0 items-center gap-2">
              <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-brand text-brand-foreground">
                <FileText className="size-3" />
              </span>
              <span className="truncate text-sm font-medium text-foreground">
                {docSnapshot.title}
              </span>
            </div>
            <span className="shrink-0 text-[11px] text-muted-foreground">{views} 次浏览</span>
          </div>
        </header>

        <main>
          {/* 快照冻结偏好（§6）：有则注入作者的块偏好（客户端挂载后生效）。 */}
          <FrozenPrefsSync prefsJson={docSnapshot.prefs} />
          <SharedDoc content={docSnapshot.content} />
        </main>

        <Link
          href="/"
          className="group fixed bottom-6 right-6 z-40 inline-flex items-center gap-2 rounded-full bg-brand px-4 py-2.5 text-sm font-medium text-brand-foreground shadow-panel-lg transition hover:-translate-y-0.5 hover:opacity-95 print:hidden"
        >
          <Sparkles className="size-4" />
          自己做一个
        </Link>
      </div>
    );
  }

  // 工件分支：下面的 snapshot 一定存在（两个都查过）。
  const artifactSnapshot = snapshot!;

  try {
    await prisma.snapshot.update({
      where: { shareId },
      data: { views: { increment: 1 } },
    });
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[loom] 浏览量累加失败：", e);
  }

  const blocks = parseBlockNodes(artifactSnapshot.blocks);

  return (
    <div className="relative min-h-screen bg-transparent">
      {/* 顶部细导航：分享页的首要目的是"看内容"，导航只留一条不会干扰的细条 */}
      <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08] print:hidden">
        <div className="mx-auto flex h-12 max-w-6xl items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-brand text-brand-foreground">
              <Layers className="size-3" />
            </span>
            <span className="truncate text-sm font-medium text-foreground">
              {artifactSnapshot.title}
            </span>
          </div>
          <span className="shrink-0 text-[11px] text-muted-foreground">
            {artifactSnapshot.views + 1} 次浏览
          </span>
        </div>
      </header>

      <main>
        {/* 快照冻结偏好（§6）：有则注入作者的块偏好；themeId 是旧链接的
            兼容通路（§7.3），两套并存——prefs 优先的语义在渲染端天然成立
            （偏好 fill-missing 只接管默认值，主题 vars 铺的是容器环境）。 */}
        <FrozenPrefsSync prefsJson={artifactSnapshot.prefs} />
        <SharedArtifact blocks={blocks} themeId={artifactSnapshot.themeId} />
      </main>

      {/* 右下角悬浮入口：给访客一条"我也能做一个"的路径，
          这是分享页存在的第二重目的——它是产品最好的落地页。 */}
      <Link
        href="/"
        className="group fixed bottom-6 right-6 z-40 inline-flex items-center gap-2 rounded-full bg-brand px-4 py-2.5 text-sm font-medium text-brand-foreground shadow-panel-lg transition hover:-translate-y-0.5 hover:opacity-95 print:hidden"
      >
        <Sparkles className="size-4" />
        自己做一个
      </Link>
    </div>
  );
}
