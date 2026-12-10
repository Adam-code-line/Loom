import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ActivityBell } from "@/components/docs/ActivityBell";
import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { AppShell } from "@/components/layout/AppShell";
import { WikiGraph } from "@/components/wiki/WikiGraph";
import { sessionUser } from "@/lib/session";

/**
 * 知识图谱 /docs/graph（智库可感知方案 阶段二）。
 *
 * 图谱是沉浸式镜头：不挂常驻左栏，画布从顶栏下方一直铺到视口底部，
 * 操作收进浮动工具条。数据走 /api/wiki/graph（画布依赖 window，必须 CSR）。
 * `?from=` 记录进入前的镜头，退出时回到来源；会话失效送登录页。
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "知识图谱 · Loom",
};

export default async function WikiGraphPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; doc?: string }>;
}) {
  const user = await sessionUser();
  if (!user) {
    redirect("/login?next=" + encodeURIComponent("/docs/graph"));
  }

  const params = await searchParams;
  // 只接受站内知识区路径，避免把外部地址带进返回按钮。
  const from =
    params.from && params.from.startsWith("/docs/") && !params.from.startsWith("//")
      ? params.from
      : "/docs/wiki";

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[{ label: "知识库", href: "/docs/wiki" }, { label: "图谱" }]}
        actions={<ActivityBell />}
      />
      <main className="flex min-h-0 flex-1 flex-col px-3 pb-3 pt-3 print:hidden">
        <WikiGraph fromHref={from} focusDocId={params.doc} />
      </main>
    </AppShell>
  );
}
