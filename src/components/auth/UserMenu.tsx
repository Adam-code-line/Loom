"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, LogOut, Monitor, Moon, Settings, Sun } from "lucide-react";

import { useTheme } from "@/lib/hooks/use-theme";
import { authClient } from "@/lib/auth-client";
import { useHydratePreferences } from "@/lib/preferences/store";
import type { ThemeMode } from "@/lib/theme/mode";

/**
 * 统一用户入口（块个性化方案 §12.2）：头像 + 下拉（账号 / 偏好中心 /
 * 主题三态 / 退出）。自己用 useSession 拉会话（不依赖 RSC 传 prop），
 * 所以任何头部都能直接塞。未登录渲染"登录"链接——middleware 会把无
 * cookie 的访问重定向到 /login，这里是兜底的显式入口。
 *
 * 主题项复用 useTheme（真相在 DOM class + localStorage，菜单里只是
 * 读写入口，不在 React 里存第二份）；点外面收起（与 ActivityBell 同款）。
 */

const THEME_OPTIONS: Array<{ mode: ThemeMode; label: string; icon: typeof Sun }> = [
  { mode: "light", label: "亮色", icon: Sun },
  { mode: "dark", label: "暗色", icon: Moon },
  { mode: "system", label: "跟随系统", icon: Monitor },
];

export function UserMenu() {
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();
  const { mode, mounted: themeMounted, setTheme } = useTheme();
  // 偏好 hydrate：UserMenu 挂在所有登录可见的页头（期②定案），登录后
  // 拉一次全量偏好写进 zustand store，供块渲染合并消费。
  useHydratePreferences(!isPending && Boolean(session?.user));
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  if (isPending) return <span className="size-7 animate-pulse rounded-full bg-foreground/10" />;

  if (!session?.user) {
    return (
      <a
        href="/login"
        className="rounded-lg border border-foreground/10 px-2.5 py-1 text-xs text-muted-foreground transition hover:text-foreground"
      >
        登录
      </a>
    );
  }

  const user = session.user;
  const label = user.name || user.email;
  const initial = (label?.[0] ?? "·").toUpperCase();

  return (
    <div className="relative" ref={rootRef}>
      {/* 头像按钮：有图用图，没图用名字首字母（brand 底白字，对比够）。 */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={user.email}
        aria-expanded={open}
        aria-label="账号菜单"
        className="flex size-7 items-center justify-center overflow-hidden rounded-full border border-foreground/15 shadow-panel transition hover:border-foreground/30"
      >
        {user.image ? (
          // eslint-disable-next-line @next/next/no-img-element -- better-auth 头像 URL 任意域，next/image 白名单化不值得
          <img src={user.image} alt="" className="size-full object-cover" />
        ) : (
          <span className="flex size-full items-center justify-center bg-brand/85 text-[11px] font-medium text-white">
            {initial}
          </span>
        )}
      </button>

      {open ? (
        <div className="absolute right-0 top-9 z-50 w-56 rounded-xl border border-foreground/[0.08] bg-card p-2 shadow-panel">
          {/* 账号信息（只读展示）：name + email，跳设置总页。 */}
          <Link
            href="/settings"
            onClick={() => setOpen(false)}
            className="block rounded-lg px-2 py-1.5 transition hover:bg-foreground/[0.04]"
          >
            <span className="block truncate text-xs font-medium text-foreground">{label}</span>
            <span className="block truncate text-[11px] text-muted-foreground">{user.email}</span>
          </Link>

          <div className="my-1.5 border-t border-foreground/[0.08]" />

          {/* 主题三态：当前项打勾。SSR 首帧不渲染勾选状态（themeMounted）。 */}
          <div>
            <p className="px-2 py-1 text-[10px] text-muted-foreground">外观</p>
            {THEME_OPTIONS.map(({ mode: m, label: l, icon: Icon }) => (
              <button
                key={m}
                type="button"
                onClick={() => setTheme(m)}
                disabled={!themeMounted}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground disabled:opacity-60"
              >
                <Icon className="size-3.5" />
                {l}
                {themeMounted && mode === m ? <Check className="ml-auto size-3 text-brand" /> : null}
              </button>
            ))}
          </div>

          <div className="my-1.5 border-t border-foreground/[0.08]" />

          <Link
            href="/settings"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground"
          >
            <Settings className="size-3.5" />
            偏好中心
          </Link>

          <button
            type="button"
            onClick={async () => {
              setOpen(false);
              await authClient.signOut();
              router.push("/login");
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground"
          >
            <LogOut className="size-3.5" />
            退出登录
          </button>
        </div>
      ) : null}
    </div>
  );
}
