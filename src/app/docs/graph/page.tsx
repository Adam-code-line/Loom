import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ActivityBell } from "@/components/docs/ActivityBell";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { WikiGraph } from "@/components/wiki/WikiGraph";
import { sessionUser } from "@/lib/session";

/**
 * 知识图谱 /docs/graph（智库可感知方案 阶段二）。
 *
 * 与知识库、全部文档共用 KnowledgeShell：顶栏在页面级，左栏常驻，
 * 画布撑满中栏。数据走 /api/wiki/graph（画布依赖 window，必须 CSR）。
 * 会话失效送登录页，与 /docs 同口径。
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "知识图谱 · Loom",
};

export default async function WikiGraphPage() {
  const user = await sessionUser();
  if (!user) {
    redirect("/login?next=" + encodeURIComponent("/docs/graph"));
  }
  return (
    <AppShell>
      <AppHeader
        title="知识库"
        titleExtra={<span className="shrink-0 text-xs text-muted-foreground">图谱</span>}
        maxWidth="max-w-[1440px]"
        actions={<ActivityBell />}
      />
      <KnowledgeShell fill sidebar={<KnowledgeSidebar view="graph" />}>
        <WikiGraph />
      </KnowledgeShell>
    </AppShell>
  );
}
