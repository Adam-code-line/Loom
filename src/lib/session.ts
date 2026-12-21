/**
 * 服务端会话读取与登录跳转入口（docs/06-工程与基础设施/上线前准备方案.md §1.3）。
 *
 * 所有归属过滤都从这里拿 userId：
 *   - requireUser(req)：API 路由（从请求头验会话，未登录抛 401）；
 *   - sessionUser()：RSC 页面（从 next/headers 验会话，未登录返回 null，
 *     由 middleware 的 cookie 探测先一步把人导去 /login）；
 *   - redirectToLogin(next?)：RSC 页面未登录跳转（绝对地址，含对外 origin）；
 *   - publicOrigin()：对外 origin 推导——反代后不能 redirect 相对路径，见 request-origin.ts。
 */
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { originFromHeaders } from "@/lib/request-origin";

export type SessionUser = {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
};

export async function requireUser(req: Request): Promise<SessionUser> {
  const session = await auth.api.getSession({ headers: req.headers });
  const user = session?.user;
  if (!user) {
    throw new HttpError(401, "请先登录");
  }
  return user as SessionUser;
}

export async function sessionUser(): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  return (session?.user as SessionUser | undefined) ?? null;
}

/**
 * 当前请求的对外 origin（浏览器地址栏里的那个）。
 * 不能直接 redirect("/...")：Next 会把相对路径补成启动时绑定地址
 * （http://localhost:3000），原因见 request-origin.ts。
 */
export async function publicOrigin(): Promise<string> {
  const h = await headers();
  return originFromHeaders(
    (name) => h.get(name),
    process.env.BETTER_AUTH_URL || "http://localhost:3000",
  );
}

/** 未登录 → 跳登录页并按需带 next 回跳路径（绝对地址，见 publicOrigin）。 */
export async function redirectToLogin(next?: string): Promise<never> {
  const origin = await publicOrigin();
  redirect(`${origin}/login${next ? `?next=${encodeURIComponent(next)}` : ""}`);
}

/** 带 status 的业务异常：route() 外壳会把 它映射成对应状态码的 JSON。 */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
