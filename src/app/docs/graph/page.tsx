import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { sessionUser } from "@/lib/session";
import { AppShell } from "@/components/layout/AppShell";
import { WikiGraph } from "@/components/wiki/WikiGraph";

/**
 * 知识图谱 /docs/graph（智库可感知方案 阶段二）。
 *
 * 薄壳：过登录闸后整页交给客户端组件（数据走 /api/wiki/graph，
 * 画布依赖 window 必须 CSR）。会话失效送登录页，与 /docs 同口径。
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
      <WikiGraph />
    </AppShell>
  );
}
