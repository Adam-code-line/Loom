import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, Blocks, Palette, Puzzle, User } from "lucide-react";

import { sessionUser } from "@/lib/session";

/**
 * 设置总页（块个性化方案 §12.2 期①骨架）：账号 / 外观 / 块偏好 / 扩展
 * 四个 section 的入口。外观与块偏好两个板块是后续期的落点（现在只给
 * "待实施"占位卡片，链接先指向方案文档所在章节），扩展页就地并入。
 */
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await sessionUser();
  if (!user) redirect("/login");

  const sections = [
    {
      href: "/settings/extensions",
      icon: Puzzle,
      title: "扩展",
      desc: "块、供应商、工具与扩展包的启停管理",
      ready: true,
    },
    {
      href: null,
      icon: Palette,
      title: "外观与主题",
      desc: "品牌色板、明暗模式（后续期落点，块个性化方案 §12.3）",
      ready: false,
    },
    {
      href: null,
      icon: Blocks,
      title: "块偏好",
      desc: "把就地调好的块样式设为全局默认（§12.5 偏好存储的落点）",
      ready: false,
    },
  ] as const;

  return (
    <div className="min-h-screen bg-transparent">
      <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08] print:hidden">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between gap-3 px-4">
          <div className="flex items-center gap-3">
            <Link
              href="/docs"
              className="inline-flex size-7 items-center justify-center rounded-lg border border-foreground/12 bg-card text-muted-foreground transition hover:text-foreground"
              title="回到文档列表"
            >
              <ArrowLeft className="size-3.5" />
            </Link>
            <span className="text-sm font-medium text-foreground">设置</span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-10">
        {/* 账号卡：只读展示（better-auth 管理的登录态，应用侧不改字段）。 */}
        <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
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
                      <span className="rounded border border-foreground/12 bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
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
    </div>
  );
}
