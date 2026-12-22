import { lookup } from "node:dns/promises";

/**
 * 剪藏共用的有界抓取（B5/B7）：页面抓取与图片本地化都走这里，
 * 统一每跳 SSRF 守卫、手动重定向、单跳超时与响应体字节上限。
 *
 * 不复用原生 `fetch` 的自动重定向：重定向到内网/回环必须在每一跳就被拒绝。
 */

/** 抓取超时与重定向上限：工具卡住会让请求卡住，两个都必须有界。 */
export const CLIP_FETCH_TIMEOUT_MS = 10_000;
export const CLIP_MAX_REDIRECTS = 3;

export type SafeFetchFailureCode =
  | "private_address"
  | "fetch_http"
  | "fetch_timeout"
  | "fetch_network"
  | "too_large"
  | "unsupported_content_type";

export interface SafeFetchFailure {
  error: SafeFetchFailureCode;
  httpStatus?: number;
  errorCode?: string;
}

export type SafeFetchResult =
  | { ok: true; bytes: Uint8Array; contentType: string; finalUrl: string; status: number }
  | { ok: false; failure: SafeFetchFailure };

export interface SafeFetchOptions {
  /** 响应体有效负载上限（解压后字节）；超限立即取消读取。 */
  maxBytes: number;
  timeoutMs: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  /** 可选：按 Content-Type 早期拒绝（在读取响应体之前）。 */
  validateContentType?: (contentType: string) => boolean;
}

/**
 * URL 规范化（幂等键的输入）：只认 http/https；去 fragment、小写 scheme/host、
 * 去默认端口、去路径尾斜杠（根路径除外）。query 原样保留——它可能是内容的一部分。
 * 不合法返回 null（宁要诚实拒绝，不要猜）。
 */
export function normalizeClipUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.hash = "";
  url.hostname = url.hostname.toLowerCase();
  if (
    (url.protocol === "http:" && url.port === "80") ||
    (url.protocol === "https:" && url.port === "443")
  ) {
    url.port = "";
  }
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  }
  return url.toString();
}

/** 私网/环回 IP 判定（SSRF 防护）：IPv4 各保留段 + IPv6 环回/ULA/链路本地。 */
export function isPrivateIp(ip: string): boolean {
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::") return true;
  if (lower.startsWith("fe80") || lower.startsWith("fc") || lower.startsWith("fd")) return true;
  // IPv4-mapped IPv6（::ffff:10.0.0.1）按 IPv4 判。
  const mapped = lower.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mapped) return isPrivateIp(mapped[1]);
  return false;
}

/** 主机名黑名单：字面 IP 走 isPrivateIp；localhost 及其变体直接拒。 */
export function isBlockedHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) return isPrivateIp(host);
  return false;
}

function errorCodeOf(e: unknown): string | undefined {
  const pick = (value: unknown): string | undefined => {
    const code = value && typeof value === "object" ? (value as { code?: unknown }).code : undefined;
    return typeof code === "string" && code ? code : undefined;
  };
  const direct = pick(e);
  if (direct) return direct;
  const cause = e && typeof e === "object" ? (e as { cause?: unknown }).cause : undefined;
  const fromCause = pick(cause);
  if (fromCause) return fromCause;
  const errors = cause && typeof cause === "object" ? (cause as { errors?: unknown }).errors : undefined;
  if (Array.isArray(errors)) {
    for (const item of errors) {
      const code = pick(item);
      if (code) return code;
    }
  }
  return undefined;
}

/**
 * fetch / 读体异常 → 失败码 + 系统错误码。
 * Node fetch 的网络错误是 `TypeError: fetch failed`，真实错误码在 `cause.code`
 * （多地址时在 `AggregateError.errors[].code`）；超时是顶层 `TimeoutError`。
 */
export function clipFetchFailure(e: unknown): {
  error: "fetch_timeout" | "fetch_network";
  errorCode?: string;
} {
  const name = e && typeof e === "object" ? (e as { name?: unknown }).name : undefined;
  if (name === "TimeoutError" || name === "AbortError") return { error: "fetch_timeout" };
  const errorCode = errorCodeOf(e);
  return errorCode ? { error: "fetch_network", errorCode } : { error: "fetch_network" };
}

/** 单跳守卫：协议 + 主机黑名单 + DNS 解析结果全部过一遍（重定向每跳都查）。 */
async function assertPublicUrl(url: URL): Promise<SafeFetchFailure | null> {
  if (isBlockedHost(url.hostname)) return { error: "private_address" };
  try {
    const addrs = await lookup(url.hostname, { all: true });
    if (addrs.some((a) => isPrivateIp(a.address))) return { error: "private_address" };
  } catch (e) {
    return { error: "fetch_network", errorCode: errorCodeOf(e) ?? "dns_lookup_failed" };
  }
  return null;
}

/**
 * 有界读取响应体（解压后字节）：`Content-Length` 只做快速失败提示（它可能是压缩后的
 * 线路字节），真实上限按流式累计判定；超限立即 cancel 并返回 null。
 */
export async function readBoundedHtmlBytes(
  res: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.byteLength > maxBytes ? null : bytes;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.byteLength === 0) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * 带 SSRF 守卫与有界读取的抓取：每跳校验公网地址、手动跟随重定向（最多 maxRedirects 跳）、
 * 单跳超时、响应体上限。调用方拿到 bytes 后自行按 charset 解码或做魔数嗅探。
 */
export async function safeFetchBytes(
  rawUrl: string,
  options: SafeFetchOptions,
): Promise<SafeFetchResult> {
  let initial: URL;
  try {
    initial = new URL(rawUrl);
  } catch {
    return { ok: false, failure: { error: "fetch_network", errorCode: "invalid_url" } };
  }
  if (initial.protocol !== "http:" && initial.protocol !== "https:") {
    return { ok: false, failure: { error: "private_address" } };
  }
  const maxRedirects = options.maxRedirects ?? CLIP_MAX_REDIRECTS;
  let current = initial;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const blocked = await assertPublicUrl(current);
    if (blocked) return { ok: false, failure: blocked };
    let res: Response;
    try {
      res = await fetch(current.toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs),
        headers: options.headers,
      });
    } catch (e) {
      return { ok: false, failure: clipFetchFailure(e) };
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      void res.body?.cancel().catch(() => {});
      let next: string | null = null;
      if (location) {
        try {
          next = normalizeClipUrl(new URL(location, current).toString());
        } catch {
          next = null;
        }
      }
      if (!next) return { ok: false, failure: { error: "fetch_network", errorCode: "redirect_invalid" } };
      current = new URL(next);
      continue;
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, failure: { error: "fetch_http", httpStatus: res.status } };
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (options.validateContentType && !options.validateContentType(contentType)) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, failure: { error: "unsupported_content_type" } };
    }
    try {
      const bytes = await readBoundedHtmlBytes(res, options.maxBytes);
      if (bytes === null) return { ok: false, failure: { error: "too_large" } };
      return {
        ok: true,
        bytes,
        contentType,
        finalUrl: current.toString(),
        status: res.status,
      };
    } catch (e) {
      return { ok: false, failure: clipFetchFailure(e) };
    }
  }
  return { ok: false, failure: { error: "fetch_network", errorCode: "too_many_redirects" } };
}
