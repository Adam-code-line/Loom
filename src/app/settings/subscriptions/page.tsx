import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { SubscriptionPanel, type SubscriptionView } from "@/components/settings/SubscriptionPanel";
import { prisma } from "@/lib/db";
import { redirectToLogin, sessionUser } from "@/lib/session";

/**
 * /settings/subscriptions —— 订阅源管理（批 6 A6）。
 *
 * 页面只负责壳与首屏数据；新增 / 启停 / 重试 / 取消都在客户端面板里走 API。
 * 订阅只写 Inbox 草稿，转正与编辑仍由人做。
 */
export const dynamic = "force-dynamic";

export default async function SubscriptionsSettingsPage() {
  const user = await sessionUser();
  if (!user) return redirectToLogin();

  const rows = await prisma.inboxSubscription.findMany({
    where: { ownerId: user.id },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      url: true,
      title: true,
      enabled: true,
      lastFetchedAt: true,
      lastError: true,
      failureCount: true,
    },
  });
  const initial: SubscriptionView[] = rows.map((row) => ({
    ...row,
    lastFetchedAt: row.lastFetchedAt ? row.lastFetchedAt.toISOString() : null,
  }));

  return (
    <AppShell>
      <AppHeader
        back={{ href: "/settings", title: "返回设置", history: true }}
        title="订阅源"
        maxWidth="max-w-3xl"
      />
      <main className="mx-auto max-w-3xl px-4 py-8">
        <SubscriptionPanel initial={initial} />
      </main>
    </AppShell>
  );
}
