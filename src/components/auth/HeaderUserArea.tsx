"use client";

import { authClient } from "@/lib/auth-client";

import { ThemeToggle } from "@/components/ThemeToggle";
import { UserMenu } from "./UserMenu";

/**
 * 用户区（登录态感知）：未登录 = 明暗切换键 + 登录链接；
 * 已登录 = 只有 UserMenu（主题三态收进下拉，外置切换键就多余了）。
 * P4 起挂在左轨底部（桌面常驻 / 移动抽屉里），首页 landing 头部仍直接使用；
 * isPending 期间渲染同尺寸占位，避免切换键闪现又消失的抖动。
 */
export function HeaderUserArea() {
  const { data: session, isPending } = authClient.useSession();
  if (isPending) return <span className="size-7 animate-pulse rounded-full bg-foreground/10" />;
  return (
    <>
      {!session?.user ? <ThemeToggle /> : null}
      <UserMenu />
    </>
  );
}
