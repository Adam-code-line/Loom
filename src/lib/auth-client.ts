"use client";

/**
 * Better Auth 客户端（React hooks + 魔法链接插件）。
 *
 * 用法：
 *   - authClient.useSession()        当前会话（组件里判登录态）；
 *   - authClient.signIn.magicLink()  发魔法链接；
 *   - authClient.signOut()           登出。
 */
import { createAuthClient } from "better-auth/react";
import { magicLinkClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({
  plugins: [magicLinkClient()],
});
