import { lookup } from "node:dns/promises";

import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";

import { logEvent } from "@/lib/observability";
import { createDoc, type Doc } from "@/lib/documents/types";
import { docWriteData } from "@/lib/db-mappers";
import { snapshotDocument } from "@/lib/documents/revisions";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { scheduleSemantics } from "@/lib/context/semantics";
import { contentHash } from "@/lib/wiki/content-hash";
import { IMPORT_FILE_MAX } from "@/lib/wiki/import-md";
import { htmlToMarkdown } from "@/lib/wiki/markdown";
import { prisma } from "@/lib/db";
import { recordDocumentCreated } from "@/lib/wiki/updates-record";
import type { ToolExecContext } from "@/lib/extensions/types";

export { htmlToMarkdown } from "@/lib/wiki/markdown";

/**
 * 网页剪藏（docs/05-对话与Agent/外部上下文源方案.md P0）：外部内容的进水口。
 *
 * 立场（方案决策 1/2）：剪藏产物是 **Inbox 草稿**，不是转正文档——
 * 检索 / 三级注入 / MCP 一致排除草稿，所以"不签收 = 对 AI 不存在"，
 * 防退化靠这道现成的闸，不靠限制数量。
 *
 * 纯函数（URL 规范化 / 幂等键 / 私网判定 / 正文提取）独立导出，verify 直测；
 * IO 层 clipWebPage 是唯一落库入口，复用 import-md 同款管线
 * （建稿 → 版本快照 → 语义调度 → 双链重算），规则不抄两份。
 */

/** 抓取超时与重定向上限：工具卡住会让请求卡住，两个都必须有界。 */
export const CLIP_FETCH_TIMEOUT_MS = 10_000;
export const CLIP_MAX_REDIRECTS = 3;

export type ClipFailure =
  | "invalid_url"
  | "private_address"
  | "fetch_http"
  | "fetch_timeout"
  | "fetch_network"
  | "too_large"
  | "not_html"
  | "extract_failed"
  | "save_failed";

/** 失败返回：失败码 + 结构化详情（详情只记形态，不记 URL / 正文）。 */
export interface ClipFailureDetail {
  error: ClipFailure;
  httpStatus?: number;
  errorCode?: string;
}

/** 失败原因 → 基础报错与状态码（带状态码 / 错误码的分档文案由 `clipFailureResponse` 在此之上拼）。 */
export const CLIP_FAILURE_MESSAGES: Record<ClipFailure, { message: string; status: number }> = {
  invalid_url: { message: "URL 不合法：只支持 http/https 的完整链接", status: 422 },
  private_address: { message: "拒绝抓取内网/本机地址", status: 403 },
  fetch_http: { message: "目标站返回了非成功响应", status: 502 },
  fetch_timeout: { message: `抓取超时（${CLIP_FETCH_TIMEOUT_MS / 1000} 秒）`, status: 504 },
  fetch_network: { message: "网络错误", status: 502 },
  too_large: { message: "页面过大（超过 512K 字符），请手动摘录", status: 413 },
  not_html: { message: "该链接不是 HTML 页面（可能是文件下载或接口）", status: 422 },
  extract_failed: { message: "无法提取正文（可能是动态渲染或需要登录的页面）", status: 422 },
  save_failed: { message: "保存草稿失败，请稍后重试", status: 500 },
};

const NETWORK_ERROR_HINTS: Record<string, string> = {
  redirect_invalid: "目标站重定向地址不合法",
  too_many_redirects: `重定向次数过多（超过 ${CLIP_MAX_REDIRECTS} 跳）`,
  dns_lookup_failed: "域名解析失败",
};

const DNS_ERROR_CODES = new Set(["ENOTFOUND", "EAI_AGAIN"]);

/**
 * 失败详情 → 对外文案与 HTTP 状态码（站内剪藏与外部投递端点共用这一份）。
 * 静态表只兜底；带状态码 / 错误码的分档文案在这里拼，路由不得自己拼。
 */
export function clipFailureResponse(failure: ClipFailureDetail): { message: string; status: number } {
  const base = CLIP_FAILURE_MESSAGES[failure.error];
  if (failure.error === "fetch_http" && failure.httpStatus !== undefined) {
    const status = failure.httpStatus;
    if (status === 404 || status === 410) {
      return { message: `页面不存在或已删除（HTTP ${status}）`, status: base.status };
    }
    if (status === 429 || status >= 500) {
      return { message: `目标站限流或暂时不可用（HTTP ${status}）`, status: base.status };
    }
    return {
      message: `目标站拒绝了服务器访问（HTTP ${status}），可改用浏览器扩展保存正文`,
      status: base.status,
    };
  }
  if (failure.error === "fetch_network" && failure.errorCode) {
    const hint = NETWORK_ERROR_HINTS[failure.errorCode];
    if (hint) return { message: hint, status: base.status };
    if (DNS_ERROR_CODES.has(failure.errorCode)) {
      return { message: `域名解析失败（${failure.errorCode}）`, status: base.status };
    }
    return { message: `网络错误（${failure.errorCode}）`, status: base.status };
  }
  return base;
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
  if (name === "TimeoutError") return { error: "fetch_timeout" };
  const errorCode = errorCodeOf(e);
  return errorCode ? { error: "fetch_network", errorCode } : { error: "fetch_network" };
}

export interface ClipResult {
  docId: string;
  title: string;
  duplicated: boolean;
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

/** 幂等去重键：规范化 URL 的 sha1 前 16 位（与 contentHash 同算法同口径）。 */
export function clipExternalId(normalizedUrl: string): string {
  return contentHash(normalizedUrl);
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

/**
 * 正文提取：linkedom 供 DOM，Readability（Firefox 阅读模式同款）提正文。
 * 提取失败 / 正文过短（SPA、登录墙）返回 null——不落空壳草稿。
 */
export function extractArticle(
  html: string,
  url: string,
): { title: string; markdown: string } | null {
  try {
    const { document } = parseHTML(html);
    const article = new Readability(document as unknown as Document).parse();
    if (!article || !article.content) return null;
    const text = (article.textContent ?? "").trim();
    if (text.length < 50) return null;
    const title =
      article.title?.trim() ||
      (document.title ?? "").trim() ||
      new URL(url).hostname;
    const markdown = htmlToMarkdown(article.content);
    if (!markdown) return null;
    return { title, markdown };
  } catch {
    return null;
  }
}

/** 单跳守卫：协议 + 主机黑名单 + DNS 解析结果全部过一遍（重定向每跳都查）。 */
async function assertPublicUrl(url: URL): Promise<ClipFailureDetail | null> {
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
 * IO 层：剪藏一个 URL 进 Inbox（/api/wiki/clip 的执行体）。
 * 幂等：同用户同 externalId 已存在 → 直接返回既有文档（先查库再抓取，省网络）；
 * 并发撞唯一约束（P2002）→ 回查既有行，同样按 duplicated 返回。
 */
export async function clipWebPage(
  rawUrl: string,
  ctx: ToolExecContext,
): Promise<{ result: ClipResult } | ClipFailureDetail> {
  const fail = (failure: ClipFailureDetail) => {
    logEvent("wiki.clip", {
      owner: ctx.ownerId.slice(0, 8),
      outcome: "error",
      reason: failure.error,
      ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
      ...(failure.errorCode !== undefined ? { errorCode: failure.errorCode } : {}),
    });
    return failure;
  };

  const normalized = normalizeClipUrl(rawUrl);
  if (!normalized) return fail({ error: "invalid_url" });
  const externalId = clipExternalId(normalized);

  const existing = await prisma.document.findFirst({
    where: { ownerId: ctx.ownerId, externalId },
    select: { id: true, title: true },
  });
  if (existing) {
    logEvent("wiki.clip", { owner: ctx.ownerId.slice(0, 8), outcome: "duplicate" });
    return { result: { docId: existing.id, title: existing.title, duplicated: true } };
  }

  // 抓取（手动重定向：每一跳都过守卫，防 302 把人带进内网）。
  let current = new URL(normalized);
  let html: string | null = null;
  for (let hop = 0; hop <= CLIP_MAX_REDIRECTS; hop++) {
    const blocked = await assertPublicUrl(current);
    if (blocked) return fail(blocked);
    let res: Response;
    try {
      res = await fetch(current.toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(CLIP_FETCH_TIMEOUT_MS),
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; LoomClip/0.1)",
          accept: "text/html,application/xhtml+xml",
        },
      });
    } catch (e) {
      return fail(clipFetchFailure(e));
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      let next: string | null = null;
      if (location) {
        try {
          next = normalizeClipUrl(new URL(location, current).toString());
        } catch {
          next = null;
        }
      }
      if (!next) return fail({ error: "fetch_network", errorCode: "redirect_invalid" });
      current = new URL(next);
      continue;
    }
    if (!res.ok) return fail({ error: "fetch_http", httpStatus: res.status });
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
      return fail({ error: "not_html" });
    }
    try {
      html = await res.text();
    } catch (e) {
      return fail(clipFetchFailure(e));
    }
    break;
  }
  if (html === null) return fail({ error: "fetch_network", errorCode: "too_many_redirects" });
  if (html.length > IMPORT_FILE_MAX) return fail({ error: "too_large" });

  const article = extractArticle(html, current.toString());
  if (!article) return fail({ error: "extract_failed" });

  // 出处进正文首行：content 是唯一事实源，导出 / 分享 / 版本自动带上署名。
  const date = new Date().toISOString().slice(0, 10);
  const content = `> 外部剪藏 · [原文](${current.toString()}) · ${date}\n\n${article.markdown}`;
  const doc: Doc = createDoc({
    title: article.title.slice(0, 40),
    content,
    inbox: true,
    tags: [],
    sourceType: "clip",
    sourceUrl: current.toString(),
    externalId,
    fetchedAt: Date.now(),
  });

  let row: { id: string; title: string };
  try {
    row = await prisma.document.create({
      data: { ...docWriteData(doc), ownerId: ctx.ownerId },
      select: { id: true, title: true },
    });
  } catch (e) {
    // 并发剪藏同一 URL：唯一约束兜底，回查既有行按幂等返回。
    if ((e as { code?: string }).code === "P2002") {
      const again = await prisma.document.findFirst({
        where: { ownerId: ctx.ownerId, externalId },
        select: { id: true, title: true },
      });
      if (again) {
        logEvent("wiki.clip", { owner: ctx.ownerId.slice(0, 8), outcome: "duplicate" });
        return { result: { docId: again.id, title: again.title, duplicated: true } };
      }
    }
    return fail({ error: "save_failed" });
  }

  await snapshotDocument(row.id, "剪藏", ctx.ownerId);
  scheduleSemantics(row.id, 0);
  await syncDocumentLinks(row.id, ctx.ownerId, doc.content);
  await recordDocumentCreated({
    ownerId: ctx.ownerId,
    documentId: row.id,
    docKind: "",
    channel: "clip",
    actorId: ctx.ownerId,
  });

  logEvent("wiki.clip", {
    owner: ctx.ownerId.slice(0, 8),
    outcome: "ok",
    chars: content.length,
  });
  return { result: { docId: row.id, title: row.title, duplicated: false } };
}