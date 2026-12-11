import { redirect } from "next/navigation";

import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { DeliveryPanel } from "@/components/settings/DeliveryPanel";
import { McpTokensPanel } from "@/components/settings/McpTokensPanel";
import { sessionUser } from "@/lib/session";

/**
 * /settings/tokens —— MCP 个人访问令牌（docs/05-对话与Agent/外部使用与集成优化方案.md §3.3.2）。
 *
 * 页面只负责壳与说明；令牌的创建/列表/撤销都在客户端面板里走 API。
 * 明文只在创建响应出现一次，服务端只存哈希。
 */
export const dynamic = "force-dynamic";

export default async function McpTokensPage() {
  const user = await sessionUser();
  if (!user) redirect("/login");

  return (
    <AppShell>
      <AppHeader
        back={{ href: "/settings", title: "返回设置", history: true }}
        title="访问令牌"
        maxWidth="max-w-3xl"
      />
      <main className="mx-auto max-w-3xl px-4 py-8">
        <div className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
          <h1 className="text-sm font-medium text-foreground">MCP / 外部接入令牌</h1>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            令牌代表你本人访问 Loom 的只读数据（可选收件箱写入）。它只存 sha256 哈希，
            创建后明文只显示一次；随时可以撤销，撤销后立即失效。
            草稿（Inbox）对任何令牌都不可读。
          </p>
        </div>
        <div className="mt-4">
          <McpTokensPanel />
        </div>
        <div className="mt-4">
          <DeliveryPanel />
        </div>
      </main>
    </AppShell>
  );
}
