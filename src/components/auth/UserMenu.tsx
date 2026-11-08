"use client";

import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";

import { authClient } from "@/lib/auth-client";

/**
 * 会话角标 + 登出按钮。自己用 useSession 拉会话（不依赖 RSC 传 prop），
 * 所以任何头部都能直接塞。未登录时渲染"登录"链接——middleware 会把
 * 无 cookie 的页面访问重定向到 /login，这里是兜底的显式入口。
 */
export function UserMenu() {
  const router = useRouter();
  const { data: session, isPending } = authClient.useSession();

  if (isPending) return <span className="size-6 animate-pulse rounded-full bg-foreground/10" />;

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

  const label = session.user.name || session.user.email;

  return (
    <span className="flex items-center gap-1.5">
      <span
        title={session.user.email}
        className="hidden max-w-40 truncate text-xs text-muted-foreground sm:inline"
      >
        {label}
      </span>
      <button
        onClick={async () => {
          await authClient.signOut();
          router.push("/login");
        }}
        title="登出"
        className="rounded-lg border border-foreground/10 p-1.5 text-muted-foreground transition hover:text-foreground"
      >
        <LogOut className="size-3.5" />
      </button>
    </span>
  );
}
