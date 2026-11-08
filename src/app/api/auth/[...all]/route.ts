import { toNextJsHandler } from "better-auth/next-js";

import { auth } from "@/lib/auth";

/**
 * /api/auth/** —— Better Auth 的全部端点（登录、回调、登出、会话查询）。
 *
 * 中间件对 /api/auth 豁免同源校验：better-auth 自带 origin 校验，
 * 不要在这里叠加第二套（两套规则迟早打架）。
 */
export const { GET, POST } = toNextJsHandler(auth);

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
