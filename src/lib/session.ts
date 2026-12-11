/**
 * 服务端会话读取的两个入口（docs/06-工程与基础设施/上线前准备方案.md §1.3）。
 *
 * 所有归属过滤都从这里拿 userId：
 *   - requireUser(req)：API 路由（从请求头验会话，未登录抛 401）；
 *   - sessionUser()：RSC 页面（从 next/headers 验会话，未登录返回 null，
 *     由 middleware 的 cookie 探测先一步把人导去 /login）。
 */
import { headers } from "next/headers";

import { auth } from "@/lib/auth";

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

/** 带 status 的业务异常：route() 外壳会把 它映射成对应状态码的 JSON。 */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
