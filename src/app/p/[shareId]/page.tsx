import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FileText, Sparkles } from "lucide-react";

import { prisma } from "@/lib/db";
import { FrozenPrefsSync } from "@/components/share/FrozenPrefsSync";
import { SharedDoc } from "@/components/share/SharedDoc";

/**
 * 公开分享页 /p/[shareId]
 *
 * 只读、无需登录、服务端渲染。内容来自发布时冻结的 DocSnapshot，因此作者之后
 * 继续编辑文档不会影响这里。
 *
 * 工件整页线退役后（docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md §2）这里只剩文档一种来源；
 * 旧工件链接对应的 Snapshot 已随退役脚本迁移成文档（或随删除失效）。
 *
 * 渲染策略：`dynamic = "force-dynamic"` 而不是静态生成——浏览量要实时累加。
 */
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ shareId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { shareId } = await params;

  const docSnapshot = await prisma.docSnapshot.findUnique({
    where: { shareId },
    select: { title: true },
  });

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

  const docSnapshot = await prisma.docSnapshot.findUnique({
    where: { shareId },
  });

  if (!docSnapshot) notFound();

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
          <span className="shrink-0 text-2xs text-muted-foreground">{views} 次浏览</span>
        </div>
      </header>

      <main>
        {/* 快照冻结偏好（§6）：有则注入作者的块偏好（客户端挂载后生效）。 */}
        <FrozenPrefsSync prefsJson={docSnapshot.prefs} />
        <SharedDoc content={docSnapshot.content} />
      </main>

      <Link
        href="/"
        className="group fixed bottom-6 right-6 z-40 inline-flex items-center gap-2 rounded-full bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground shadow-panel-lg transition hover:-translate-y-0.5 hover:opacity-95 print:hidden"
      >
        <Sparkles className="size-4" />
        自己做一个
      </Link>
    </div>
  );
}
