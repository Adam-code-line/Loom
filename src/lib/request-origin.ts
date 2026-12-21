/**
 * 浏览器看到的对外 origin（scheme + host[:port]），从请求头推导。
 *
 * 为什么需要它：`next start -H 127.0.0.1 -p 3000` 启动时，Next 用绑定地址
 * （http://localhost:3000）作为请求的 initURL，不读 Host 头；middleware 的
 * req.nextUrl 与服务端 redirect("/...") 的相对路径都会按这个内网地址补全成
 * Location，nginx 反代后浏览器就被送去 localhost:3000。
 *
 * 优先级：X-Forwarded-Host / X-Forwarded-Proto（反代传入）→ Host → fallback。
 * 中间件（edge）与 RSC 页面（node，经 next/headers）共用这一份逻辑。
 */
export function originFromHeaders(
  get: (name: string) => string | null,
  fallback: string,
): string {
  const first = (value: string | null) => value?.split(",")[0]?.trim() || null;
  const host = first(get("x-forwarded-host")) ?? first(get("host"));
  if (!host) return fallback;
  const rawProto = first(get("x-forwarded-proto"));
  const proto =
    rawProto === "https" || rawProto === "http"
      ? rawProto
      : fallback.startsWith("https:")
        ? "https"
        : "http";
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch {
    return fallback;
  }
}
