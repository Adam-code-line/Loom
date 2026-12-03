import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, BookMarked } from "lucide-react";

import { SEED_PAGES, findSeedPage } from "@/lib/wiki/seed-pages";
import { AppShell } from "@/components/layout/AppShell";
import { RailMenuButton } from "@/components/layout/RailMenuButton";
import { SharedDoc } from "@/components/share/SharedDoc";

/**
 * 示例主题页 /docs/seed/[slug]（智库可感知方案 C）。
 *
 * 演示种子的只读渲染：复用分享页的 SharedDoc（服务端直渲、块管线全量、
 * INERT 上下文天然不可交互）。种子不进库——它是"主题页长什么样"的活样板，
 * 空状态的入口把人带到这里，看完点上面的按钮去 /c/new 建自己的第一篇。
 */
export const dynamic = "force-dynamic";

export function generateStaticParams() {
  return SEED_PAGES.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const page = findSeedPage(slug);
  return { title: `${page ? page.title : "示例"}（示例） · Loom` };
}

export default async function SeedPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const page = findSeedPage(slug);
  if (!page) notFound();

  return (
    <AppShell>
      <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08]">
        <div className="mx-auto flex h-12 max-w-6xl items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-2">
            <RailMenuButton />
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-brand text-brand-foreground">
              <BookMarked className="size-3" />
            </span>
            <span className="truncate text-sm font-medium text-foreground">
              {page.title}
            </span>
            <span className="shrink-0 rounded border border-foreground/15 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
              示例
            </span>
          </div>
          <Link
            href={`/c/new?q=${encodeURIComponent(
              `帮我起草一篇《${page.title}》主题页：用 wiki_upsert 归档。` +
                "结论先行、说人话，可以用表格块，不确定的标「待确认」。",
            )}`}
            className="shrink-0 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition hover:opacity-95"
          >
            建一篇我自己的
          </Link>
        </div>
      </header>
      <main>
        <SharedDoc content={page.content} />
      </main>
      <div className="mx-auto max-w-3xl px-4 pb-16">
        <Link
          href="/docs"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-3" />
          回到文档区
        </Link>
      </div>
    </AppShell>
  );
}
