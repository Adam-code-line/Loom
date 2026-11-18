"use client";

/**
 * Better Auth 客户端（React hooks + 魔法链接/团队插件）。
 *
 * 用法：
 *   - authClient.useSession()        当前会话（组件里判登录态）；
 *   - authClient.signIn.magicLink()  发魔法链接；
 *   - authClient.signOut()           登出；
 *   - authClient.organization.*      团队 CRUD / 邀请 / 角色（团队协作方案 §3.1，
 *                                    服务端由 organization 插件全权管理）。
 */
import { createAuthClient } from "better-auth/react";
import { magicLinkClient, organizationClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({
  plugins: [magicLinkClient(), organizationClient()],
});
