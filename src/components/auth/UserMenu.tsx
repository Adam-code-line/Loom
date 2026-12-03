"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, LogOut, Monitor, Moon, Settings, Sun } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
 * P3 起下拉换成 Radix DropdownMenu（UI 优化方案 §6）：方向键导航、
 * 焦点归还、Esc 全由原语提供；主题项复用 useTheme（真相在 DOM class +
 * localStorage，菜单里只是读写入口，不在 React 里存第二份）。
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
  // 偏好 hydrate：UserMenu 挂在所有登录可见页面的左轨底部（P4 织机壳），
  // 登录后拉一次全量偏好写进 zustand store，供块渲染合并消费。
  useHydratePreferences(!isPending && Boolean(session?.user));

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
    <DropdownMenu>
      {/* 头像按钮：有图用图，没图用名字首字母（brand 底白字，对比够）。 */}
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={user.email}
          aria-label="账号菜单"
          className="flex size-7 items-center justify-center overflow-hidden rounded-full border border-foreground/15 shadow-panel transition hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
      </DropdownMenuTrigger>

      <DropdownMenuContent className="w-56">
        {/* 账号信息（只读展示）：name + email，跳设置总页。 */}
        <DropdownMenuItem asChild className="flex-col items-start gap-0 px-2 py-1.5">
          <Link href="/settings">
            <span className="block w-full truncate text-xs font-medium text-foreground">{label}</span>
            <span className="block w-full truncate text-2xs text-muted-foreground">{user.email}</span>
          </Link>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        {/* 主题三态：当前项打勾。SSR 首帧不渲染勾选状态（themeMounted）。 */}
        <DropdownMenuLabel>外观</DropdownMenuLabel>
        {THEME_OPTIONS.map(({ mode: m, label: l, icon: Icon }) => (
          <DropdownMenuItem
            key={m}
            disabled={!themeMounted}
            onSelect={() => setTheme(m)}
            className="text-muted-foreground"
          >
            <Icon className="size-3.5" />
            {l}
            {themeMounted && mode === m ? <Check className="ml-auto size-3 text-brand" /> : null}
          </DropdownMenuItem>
        ))}

        <DropdownMenuSeparator />

        <DropdownMenuItem asChild className="text-muted-foreground">
          <Link href="/settings">
            <Settings className="size-3.5" />
            偏好中心
          </Link>
        </DropdownMenuItem>

        <DropdownMenuItem
          className="text-muted-foreground"
          onSelect={async () => {
            await authClient.signOut();
            router.push("/login");
          }}
        >
          <LogOut className="size-3.5" />
          退出登录
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
