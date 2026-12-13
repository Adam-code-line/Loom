import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { AppShell } from "@/components/layout/AppShell";
import { WikiIndexStructure } from "@/components/wiki/WikiIndexStructure";
import { loadWikiStructure } from "@/lib/wiki/load-index-structure";
import { sessionUser } from "@/lib/session";

/**
 * 目录结构工作台 /docs/wiki/structure
 * （docs/04-知识区与Wiki/索引树可视化维护与自动归位方案.md §5.2）。
 *
 * 只做两件事：取统一索引树 + 最近导航审计，交给客户端工作台。
 * 页面不查 `WikiIndexNode`、不重新拼层级；所有写入都走 §6 的 API。
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "目录结构 · Loom",
};

export default async function WikiStructurePage({
  searchParams,
}: {
  searchParams: Promise<{ focus?: string }>;
}) {
  const user = await sessionUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent("/docs/wiki/structure")}`);
  }

  const [{ view, audit }, params] = await Promise.all([
    loadWikiStructure(user.id),
    searchParams,
  ]);
  const focus =
    params.focus && view.pathById[params.focus] ? params.focus : undefined;

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[
          { label: "知识库", href: "/docs/wiki" },
          { label: "目录结构" },
        ]}
      />
      <main className="mx-auto w-full max-w-[1440px] px-4 pb-12 pt-4">
        <WikiIndexStructure
          view={view}
          audit={audit}
          initialSelectedId={focus}
        />
      </main>
    </AppShell>
  );
}
