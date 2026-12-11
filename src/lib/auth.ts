/**
 * Better Auth 服务端实例（docs/06-工程与基础设施/上线前准备方案.md §1.1）。
 *
 * 选型记录：better-auth（而不是 Auth.js v5）——DX 更好、Prisma adapter 现成、
 * 插件内置魔法链接；不引 Clerk/Supabase 这类 SaaS（用户数据不出自己的库）。
 *
 * 登录方式：**邮箱魔法链接**（magicLink 插件）——MVP 不做密码管理/重置流程，
 * Account.password 列保留，将来加邮箱密码登录零迁移。
 *
 * 发信策略（sendMagicLink）：
 *   - 配了 RESEND_API_KEY → 走 Resend REST API（不引 SDK，一个 fetch 的事）；
 *   - 没配 → 开发环境把链接打到服务端日志（点链接即登录），生产环境直接抛错
 *     （env.ts 的 assertEnv 会在启动时就拦住，这里是最后防线）；
 *   - 例外：显式设 MAGIC_LINK_LOG=1（临时演示模式，§八）时生产也走日志——
 *     演示者把日志里的链接转发给观众。这是知情降级，日志里会大声警告。
 */
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { magicLink, organization } from "better-auth/plugins";

import { prisma } from "@/lib/db";

async function sendMagicLinkEmail(email: string, url: string): Promise<void> {
  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) {
    if (process.env.NODE_ENV === "production" && process.env.MAGIC_LINK_LOG !== "1") {
      throw new Error("RESEND_API_KEY 未配置，无法发送魔法链接邮件");
    }
    // 开发环境 / 显式演示模式（MAGIC_LINK_LOG=1）：链接打到日志，点一下就登录。
    // eslint-disable-next-line no-console
    console.info(`[loom][auth] 魔法链接（日志模式，发给 ${email}，请转发给本人）：${url}`);
    return;
  }

  const from = process.env.MAGIC_LINK_FROM || "Loom <onboarding@resend.dev>";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: email,
      subject: "登录 Loom",
      html: `<p>点击下面的链接登录 Loom（15 分钟内有效）：</p><p><a href="${url}">${url}</a></p><p>如果不是你发起的登录，请忽略这封邮件。</p>`,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`魔法链接邮件发送失败（Resend ${res.status}）：${body.slice(0, 200)}`);
  }
}

export const auth = betterAuth({
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  // secret 缺失时 better-auth 在开发环境会自动生成临时 secret（重启全员掉线），
  // 生产环境由 env.ts 的 assertEnv 在启动期强制要求，双保险。
  secret: process.env.BETTER_AUTH_SECRET,
  session: {
    // 30 天滑动过期：每天最多续期一次。
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
  },
  plugins: [
    magicLink({
      sendMagicLink: ({ email, url }) => sendMagicLinkEmail(email, url),
    }),
    // 团队协作方案 §3.1：团队/成员/邀请三张表 + RBAC 全由插件管理，
    // 应用侧只读（建队/邀请/角色管理走 better-auth 客户端 API，不自写路由）。
    // 角色即插件默认的 owner / admin / member，与方案的团队角色设计一致。
    organization(),
  ],
});
