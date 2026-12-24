import Link from "next/link";
import { ArrowLeft, KeyRound, Puzzle, Rss, User } from "lucide-react";

import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { AppearancePanel } from "@/components/settings/AppearancePanel";
import { BlockPrefsPanel } from "@/components/settings/BlockPrefsPanel";
import { DataExportPanel } from "@/components/settings/DataExportPanel";
import { MascotPanel } from "@/components/settings/MascotPanel";
import { WikiAutomationPanel } from "@/components/settings/WikiAutomationPanel";
import { getAgentPrefs } from "@/lib/preferences/server";
import { redirectToLogin, sessionUser } from "@/lib/session";

/**
 * 设置总页（块个性化方案 §12.2 期①骨架）：账号 / 外观 / 块偏好 / 扩展
 * 四个 section 的入口。外观与块偏好两个板块是后续期的落点（现在只给
 * "待实施"占位卡片，链接先指向方案文档所在章节），扩展页就地并入。
 */
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await sessionUser();
  if (!user) return redirectToLogin();

  const agentPrefs = await getAgentPrefs(user.id);

  const sections = [
    {
      href: "/settings/tokens",
      icon: KeyRound,
      title: "访问令牌",
      desc: "给 MCP 客户端或外部脚本签发个人访问令牌（只读 / 收件箱写入）",
      ready: true,
    },
    {
      href: "/settings/extensions",
      icon: Puzzle,
      title: "扩展",
      desc: "块、供应商、工具与扩展包的启停管理",
      ready: true,
    },
    {
      href: "/settings/subscriptions",
      icon: Rss,
      title: "订阅源",
      desc: "RSS / Atom 增量同步：更新自动进入收件箱草稿",
      ready: true,
    },
  ] as const;

  return (
    <AppShell>
      <AppHeader
        back={{ href: "/docs/wiki", title: "返回上一页", history: true }}
        title="设置"
        maxWidth="max-w-3xl"
      />

      <main className="mx-auto max-w-3xl px-4 py-10">
        {/* 账号卡：只读展示（better-auth 管理的登录态，应用侧不改字段）。 */}
        <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
          <div className="flex items-center gap-3 text-2xs text-muted-foreground">
            <User className="size-3 text-brand" />
            账号
          </div>
          <div className="mt-2.5 flex items-center gap-3">
            <div className="flex size-9 items-center justify-center overflow-hidden rounded-full border border-foreground/15">
              {user.image ? (
                // eslint-disable-next-line @next/next/no-img-element -- better-auth 头像 URL 任意域
                <img src={user.image} alt="" className="size-full object-cover" />
              ) : (
                <span className="flex size-full items-center justify-center bg-brand/85 text-xs font-medium text-white">
                  {(user.name || user.email || "·").slice(0, 1).toUpperCase()}
                </span>
              )}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-foreground">{user.name || "未命名"}</p>
              <p className="truncate text-xs text-muted-foreground">{user.email}</p>
            </div>
          </div>
        </section>

        {/* 外观与主题：预设色板选择（期③真面板，SSR 注入 + 客户端实时换装）。 */}
        <div className="mt-4">
          <AppearancePanel />
        </div>

        {/* 块偏好：色板/结构偏好/按类型开关（期④真面板；取参默认在编辑面板就地设）。 */}
        <div className="mt-4">
          <BlockPrefsPanel />
        </div>

        {/* 鲁姆显隐 / 专注模式：dock 上「隐藏」的恢复入口（方案 §4）。 */}
        <div className="mt-4">
          <MascotPanel />
        </div>

        {/* Agent 自动化：每周体检开关（P3-1，默认关）。 */}
        <div className="mt-4">
          <WikiAutomationPanel
            initialAutoLint={agentPrefs.autoLintWeekly}
            initialAutoCompile={agentPrefs.autoCompile}
            initialAutoApplyLowRisk={agentPrefs.autoApplyLowRisk}
            initialAutoFileReports={agentPrefs.autoFileReports}
            initialWriting={agentPrefs.writing}
            deployEnabled={process.env.LOOM_AGENT_AUTO === "1"}
          />
        </div>

        {/* 数据导出：全量 ZIP（F4，知识资产的出口）。 */}
        <div className="mt-4">
          <DataExportPanel />
        </div>

        <div className="mt-4 space-y-3">
          {sections.map(({ href, icon: Icon, title, desc, ready }) => {
            const inner = (
              <>
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-foreground/12 bg-muted/40">
                  <Icon className="size-4 text-muted-foreground" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium text-foreground">
                    {title}
                    {!ready ? (
                      <span className="rounded border border-foreground/12 bg-muted/60 px-1.5 py-0.5 text-3xs text-muted-foreground">
                        待实施
                      </span>
                    ) : null}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{desc}</p>
                </div>
                {ready ? <ArrowLeft className="size-3.5 rotate-180 text-muted-foreground" /> : null}
              </>
            );
            return href ? (
              <Link
                key={title}
                href={href}
                className="flex items-center gap-3 rounded-xl border border-foreground/[0.08] bg-card/60 p-4 shadow-panel transition hover:border-foreground/25"
              >
                {inner}
              </Link>
            ) : (
              <div
                key={title}
                className="flex items-center gap-3 rounded-xl border border-foreground/[0.06] bg-card/30 p-4 opacity-70"
              >
                {inner}
              </div>
            );
          })}
        </div>
      </main>
    </AppShell>
  );
}
