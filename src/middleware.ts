/**
 * 全站中间件（docs/06-工程与基础设施/上线前准备方案.md §2.3 + §3.2 页面保护）。
 *
 * 三件事，刻意都保持"便宜"（middleware 跑在 edge，碰不到数据库）：
 *
 * 1. **页面保护**：受保护页面无会话 cookie → 重定向 /login?next=来源页。
 *    只探测 cookie 存在性（不发数据库查询）——真正的会话验证在 RSC/API 里做，
 *    这里只是把"明显没登录"的人尽早送走，省一次服务端渲染。
 * 2. **同源校验**：非 GET 的 /api/**（/api/auth 豁免，better-auth 自带 origin 校验）
 *    带 Origin 头时必须同源——防第三方网页里嵌 JS 白嫖访客身份调付费接口。
 *    主动不带 Origin 的服务端调用不受影响（服务端间调用本来就没有浏览器 CSRF 面）。
 *    **Bearer 令牌端点豁免**：它们不读 Cookie，身份只来自 Authorization，
 *    跨站页面既拿不到令牌也无法伪造；而浏览器扩展的 Origin 是
 *    `chrome-extension://<id>`，与 Host 必然不同——不豁免会把扩展投递全部拦掉。
 * 3. **安全响应头**：全站统一加，省得每个路由自己记得加。
 */
import { NextRequest, NextResponse } from "next/server";

import { originFromHeaders } from "@/lib/request-origin";

/** better-auth 的会话 cookie（https 下自动加 __Secure- 前缀）。 */
const SESSION_COOKIES = ["better-auth.session_token", "__Secure-better-auth.session_token"];

/** 不需要登录的页面：落地页 / 登录页 / 公开分享页。 */
const PUBLIC_PAGES = new Set(["/", "/login"]);

/**
 * Bearer 令牌型 API：不用 Cookie 鉴权，跳过同源校验。
 * `/api/mcp` 是精确路径；`/api/external/*` 覆盖 inbox / clip / context。
 */
const TOKEN_API_EXACT = new Set(["/api/mcp"]);
const TOKEN_API_PREFIX = "/api/external/";

function isTokenApi(pathname: string): boolean {
  return TOKEN_API_EXACT.has(pathname) || pathname.startsWith(TOKEN_API_PREFIX);
}

function hasSessionCookie(req: NextRequest): boolean {
  return SESSION_COOKIES.some((name) => req.cookies.has(name));
}

function isPublicPath(pathname: string): boolean {
  return (
    PUBLIC_PAGES.has(pathname) ||
    pathname.startsWith("/p/") || // 公开分享页（只读快照）
    pathname.startsWith("/images/") ||
    pathname === "/manifest.json" ||
    pathname === "/robots.txt"
  );
}

export function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const isApi = pathname.startsWith("/api/");
  const isAuthApi = pathname.startsWith("/api/auth");

  // 1. 同源校验（非 GET 的业务 API；Bearer 端点不适用 CSRF 防护）
  if (isApi && !isAuthApi && !isTokenApi(pathname) && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const origin = req.headers.get("origin");
    // 没有 Origin 头 → 非浏览器客户端（curl / 服务端调用），放行；
    // 有 Origin 且与 Host 不一致 → 跨站请求，拒。
    if (origin) {
      const host = req.headers.get("host");
      let sameOrigin = false;
      try {
        sameOrigin = new URL(origin).host === host;
      } catch {
        sameOrigin = false;
      }
      if (!sameOrigin) {
        return NextResponse.json({ error: "跨站请求被拒绝" }, { status: 403 });
      }
    }
  }

  // 2. 页面保护（API 不在这里拦——路由自己返回 401 JSON，前端好处理）
  if (!isApi && !isPublicPath(pathname) && !hasSessionCookie(req)) {
    // 不能直接用 req.nextUrl 拼登录地址：next start 绑定 127.0.0.1 时它的 origin
    // 是内网地址，反代后会把浏览器重定向到 localhost:3000（见 request-origin.ts）。
    const origin = originFromHeaders((name) => req.headers.get(name), req.nextUrl.origin);
    const url = new URL(`/login?next=${encodeURIComponent(pathname + search)}`, origin);
    return NextResponse.redirect(url);
  }

  const res = NextResponse.next();

  // 3. 安全响应头
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("X-DNS-Prefetch-Control", "off");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

  return res;
}

export const config = {
  // 静态资源不进中间件（_next/static、_next/image 已排除；再排除常见静态文件后缀）
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)"],
};
