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
import {
  CLIP_HTML_MAX_BYTES,
  CONTENT_MAX_CHARS,
  TITLE_MAX_CHARS,
} from "@/lib/limits";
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
  | "page_too_large"
  | "content_too_large"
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
  page_too_large: {
    message: `原网页过大（超过 ${CLIP_HTML_MAX_BYTES / 1024 / 1024}MB），无法自动抓取，可改用浏览器扩展剪藏正文`,
    status: 413,
  },
  content_too_large: {
    message: `正文过长（超过 ${CONTENT_MAX_CHARS / 1024}K 字符），请手动摘录`,
    status: 413,
  },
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
  if (name === "TimeoutError" || name === "AbortError") return { error: "fetch_timeout" };
  const errorCode = errorCodeOf(e);
  return errorCode ? { error: "fetch_network", errorCode } : { error: "fetch_network" };
}

const CHARSET_ALIASES: Record<string, string> = {
  utf8: "utf-8",
  gb2312: "gb18030",
  gbk: "gb18030",
  "x-gbk": "gb18030",
  "gb_2312-80": "gb18030",
};

function normalizeCharsetLabel(raw: string): string {
  const lower = raw.trim().toLowerCase().replace(/^["']|["']$/g, "");
  return CHARSET_ALIASES[lower] ?? lower;
}

/**
 * 抓取页编码判定：优先 Content-Type 的 charset，其次 HTML 头部 `<meta charset>` /
 * `<meta http-equiv="content-type" content="...charset=...">` 嗅探，最后回落 utf-8。
 * `gb2312 / gbk` 统一走 `gb18030`（WHATWG 口径的超集），避免 GBK 页面乱码。
 */
export function detectHtmlCharset(contentType: string, bytes: Uint8Array): string {
  const fromHeader = /charset\s*=\s*["']?\s*([a-zA-Z0-9._:-]+)/i.exec(contentType)?.[1];
  if (fromHeader) return normalizeCharsetLabel(fromHeader);
  // 只嗅探头部 ASCII 兼容片段：meta 标签本身是 ASCII，用 latin1 解码不会破坏它。
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 8192));
  const fromMeta = /<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9._:-]+)/i.exec(head)?.[1];
  return fromMeta ? normalizeCharsetLabel(fromMeta) : "utf-8";
}

/** 字节 → HTML 字符串（按 charset 解码；未知编码标签回退 utf-8，不抛错）。 */
export function decodeHtmlBytes(bytes: Uint8Array, contentType = ""): string {
  const label = detectHtmlCharset(contentType, bytes);
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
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

/** 标题截断：剪藏与 HTML 正文投递共用同一个上限（`TITLE_MAX_CHARS`）。 */
export function clipTitle(raw: string): string {
  return raw.trim().slice(0, TITLE_MAX_CHARS);
}

/** 出处行：剪藏与 HTML 正文投递共用，content 是唯一事实源，导出 / 分享 / 版本自动带上署名。 */
export function clipProvenanceLine(url: string, date = new Date().toISOString().slice(0, 10)): string {
  return `> 外部剪藏 · [原文](${url}) · ${date}`;
}

/** 出处行 + 正文（两入口同一格式）。 */
export function withClipProvenance(url: string, markdown: string, date?: string): string {
  return `${clipProvenanceLine(url, date)}\n\n${markdown}`;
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

/** 提取策略（进 wiki.clip 事件：看回退链哪一档在兜底）。 */
export type ExtractStrategy = "readability" | "article" | "jsonld";

export interface ExtractedArticle {
  title: string;
  markdown: string;
  strategy: ExtractStrategy;
}

/** 正文最短字数：低于此值视为没提到正文（原有门槛）。 */
const MIN_EXTRACT_CHARS = 50;
/** 质量闸门：提取字数不足 <article>/<main> 原文的这个比例，视为 Readability 选错节点。 */
const WEAK_EXTRACTION_RATIO = 0.3;
/** 原文基线低于此值时不按比例判定（太短的页面比例没有意义）。 */
const RAW_BASELINE_MIN_CHARS = 500;
/** Next.js 流式 SSR 的隐藏壳 id 形态（`<div hidden id="S:N">`）。 */
const STREAMING_SHELL_ID = /^S:\d+$/;
/** 浏览器端把 S:N 壳换进页面的内联脚本调用：`$RC("B:N","S:N")`。 */
const RSC_REPLACE_CALL = /\$RC\(\s*"[^"]*"\s*,\s*"([^"]+)"\s*\)/g;
const LAZY_SRC_ATTRS = ["data-src", "data-lazy-src", "data-original"];
const FALLBACK_DROP_SELECTOR = "script, style, noscript, template, nav, footer, aside, form, iframe";

/**
 * 放行 Next.js（React Fizz）流式 SSR 的隐藏壳：初始 HTML 把正文整块包在
 * `<div hidden id="S:N">` 里，靠内联脚本 `$RC("B:N","S:N")` 在浏览器里移掉 hidden。
 * 服务端不执行脚本，Readability 会把带 hidden 的节点当不可见整块删掉——只剩页脚站点介绍。
 * 只放行脚本里明确点名的 S:N 壳，不盲目清所有 hidden（弹窗/菜单仍归 Readability 管）。
 */
export function unhideStreamedContent(document: Document): void {
  const shellIds = new Set<string>();
  for (const script of Array.from(document.querySelectorAll("script"))) {
    const text = script.textContent ?? "";
    if (!text.includes("$RC(")) continue;
    for (const call of text.matchAll(RSC_REPLACE_CALL)) shellIds.add(call[1]);
  }
  if (shellIds.size === 0) return;
  for (const el of Array.from(document.querySelectorAll("[hidden][id]"))) {
    const id = el.getAttribute("id");
    if (id && shellIds.has(id) && STREAMING_SHELL_ID.test(id)) el.removeAttribute("hidden");
  }
}

function resolveAbsoluteUrl(raw: string, baseUrl: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(?:javascript|data|blob):/i.test(trimmed)) return null;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

function largestSrcsetUrl(srcset: string): string | null {
  let best: { url: string; weight: number } | null = null;
  for (const part of srcset.split(",")) {
    const [url = "", descriptor = ""] = part.trim().split(/\s+/);
    if (!url || /^data:/i.test(url)) continue;
    const weight = Number.parseFloat(descriptor) || 0;
    if (!best || weight >= best.weight) best = { url, weight };
  }
  return best?.url ?? null;
}

function absolutizeSrcset(srcset: string, baseUrl: string): string {
  return srcset
    .split(",")
    .map((part) => {
      const trimmed = part.trim();
      const match = trimmed.match(/^(\S+)(\s+.*)?$/);
      if (!match) return trimmed;
      const resolved = resolveAbsoluteUrl(match[1], baseUrl);
      return resolved ? `${resolved}${match[2] ?? ""}` : trimmed;
    })
    .filter(Boolean)
    .join(", ");
}

/**
 * 提取结果里的相对 URL 绝对化（a[href] / img[src] / 懒加载 data-* / srcset）：
 * 原站的 `/images/...`、`/_next/image?...` 原样进 markdown 会变成死图死链。
 */
function absolutizeFragmentUrls(fragmentHtml: string, baseUrl: string): string {
  const { document } = parseHTML(`<!doctype html><html><body>${fragmentHtml}</body></html>`);
  for (const link of Array.from(document.querySelectorAll("a[href]"))) {
    const resolved = resolveAbsoluteUrl(link.getAttribute("href") ?? "", baseUrl);
    if (resolved) link.setAttribute("href", resolved);
  }
  for (const img of Array.from(document.querySelectorAll("img"))) {
    const rawSrc = img.getAttribute("src")?.trim() ?? "";
    const lazySrc =
      LAZY_SRC_ATTRS.map((attr) => img.getAttribute(attr)?.trim() ?? "").find(Boolean) ?? "";
    let src = rawSrc;
    if (!src || /^data:/i.test(src)) src = lazySrc;
    if (!src) src = largestSrcsetUrl(img.getAttribute("srcset") ?? "") ?? "";
    const resolved = src ? resolveAbsoluteUrl(src, baseUrl) : null;
    if (resolved) img.setAttribute("src", resolved);
    const srcset = img.getAttribute("srcset");
    if (srcset) img.setAttribute("srcset", absolutizeSrcset(srcset, baseUrl));
  }
  for (const source of Array.from(document.querySelectorAll("source[srcset]"))) {
    const srcset = source.getAttribute("srcset") ?? "";
    source.setAttribute("srcset", absolutizeSrcset(srcset, baseUrl));
  }
  return document.body?.innerHTML ?? fragmentHtml;
}

function textLengthOf(el: Element): number {
  return (el.textContent ?? "").trim().length;
}

/** 正文容器基线：优先最长的 <article>，没有再取最长的 <main>。 */
function mainContentElement(document: Document): Element | null {
  const byLength = (a: Element, b: Element) => textLengthOf(b) - textLengthOf(a);
  const article = Array.from(document.querySelectorAll("article")).sort(byLength)[0];
  if (article && textLengthOf(article) >= MIN_EXTRACT_CHARS) return article;
  const main = Array.from(document.querySelectorAll("main")).sort(byLength)[0];
  return main && textLengthOf(main) >= MIN_EXTRACT_CHARS ? main : null;
}

function isWeakExtraction(textLength: number, baseline: number): boolean {
  if (textLength < MIN_EXTRACT_CHARS) return true;
  return baseline >= RAW_BASELINE_MIN_CHARS && textLength < baseline * WEAK_EXTRACTION_RATIO;
}

function fallbackTitle(document: Document, url: string): string {
  return (document.title ?? "").trim() || new URL(url).hostname;
}

/** 回退 A：Readability 选错节点时，直接转 <article> / <main>。 */
function extractFromMainElement(
  html: string,
  url: string,
): { title: string; markdown: string } | null {
  const { document } = parseHTML(html);
  unhideStreamedContent(document);
  const main = mainContentElement(document);
  if (!main) return null;
  for (const junk of Array.from(main.querySelectorAll(FALLBACK_DROP_SELECTOR))) junk.remove();
  if (textLengthOf(main) < MIN_EXTRACT_CHARS) return null;
  const title =
    (main.querySelector("h1")?.textContent ?? "").trim() || fallbackTitle(document, url);
  const markdown = htmlToMarkdown(absolutizeFragmentUrls(main.innerHTML, url));
  return markdown ? { title, markdown } : null;
}

function findJsonLdArticleBody(node: unknown): { title?: string; body: string } | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findJsonLdArticleBody(item);
      if (hit) return hit;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  const record = node as Record<string, unknown>;
  const body = typeof record.articleBody === "string" ? record.articleBody.trim() : "";
  if (body.length >= MIN_EXTRACT_CHARS) {
    return {
      title: typeof record.headline === "string" ? record.headline : undefined,
      body,
    };
  }
  return record["@graph"] ? findJsonLdArticleBody(record["@graph"]) : null;
}

function plainTextToMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .join("\n\n");
}

/** 回退 B：结构化数据里带全文（JSON-LD articleBody）时直接取。 */
function extractFromJsonLd(
  html: string,
  url: string,
): { title: string; markdown: string } | null {
  const { document } = parseHTML(html);
  for (const script of Array.from(
    document.querySelectorAll('script[type="application/ld+json"]'),
  )) {
    let data: unknown;
    try {
      data = JSON.parse(script.textContent ?? "");
    } catch {
      continue;
    }
    const found = findJsonLdArticleBody(data);
    if (!found) continue;
    const markdown = plainTextToMarkdown(found.body);
    if (markdown.length < MIN_EXTRACT_CHARS) continue;
    const title = (found.title ?? "").trim() || fallbackTitle(document, url);
    return { title, markdown };
  }
  return null;
}

/**
 * 正文提取：linkedom 供 DOM，Readability（Firefox 阅读模式同款）提正文。
 * 三道加固：
 *   1. 先放行 Next.js 流式隐藏壳（见 unhideStreamedContent）；
 *   2. 质量闸门：结果过短或远小于原文 <article>/<main>，视为选错节点，
 *      依次回退「<article>/<main> 直接转」→「JSON-LD articleBody」；
 *   3. 相对 URL 绝对化后再转 markdown。
 * 全部失败（SPA、登录墙）返回 null——不落空壳草稿。
 */
export function extractArticle(html: string, url: string): ExtractedArticle | null {
  try {
    const { document } = parseHTML(html);
    unhideStreamedContent(document);
    const baselineEl = mainContentElement(document);
    const baseline = baselineEl ? textLengthOf(baselineEl) : 0;

    const article = new Readability(document as unknown as Document).parse();
    const articleText = (article?.textContent ?? "").trim();
    if (article?.content && !isWeakExtraction(articleText.length, baseline)) {
      const markdown = htmlToMarkdown(absolutizeFragmentUrls(article.content, url));
      if (markdown) {
        const title = article.title?.trim() || fallbackTitle(document, url);
        return { title, markdown, strategy: "readability" };
      }
    }

    const fromMain = extractFromMainElement(html, url);
    if (fromMain) return { ...fromMain, strategy: "article" };
    const fromJsonLd = extractFromJsonLd(html, url);
    if (fromJsonLd) return { ...fromJsonLd, strategy: "jsonld" };
    return null;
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
      void res.body?.cancel().catch(() => {});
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
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      return fail({ error: "fetch_http", httpStatus: res.status });
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
      void res.body?.cancel().catch(() => {});
      return fail({ error: "not_html" });
    }
    try {
      // 抓取页先按独立字节上限有界读取（防 OOM / 流量放大），再按 charset 解码；
      // 最终正文仍按 CONTENT_MAX_CHARS 单独判定，两件事不混用。
      const bytes = await readBoundedHtmlBytes(res, CLIP_HTML_MAX_BYTES);
      if (bytes === null) return fail({ error: "page_too_large" });
      html = decodeHtmlBytes(bytes, contentType);
    } catch (e) {
      return fail(clipFetchFailure(e));
    }
    break;
  }
  if (html === null) return fail({ error: "fetch_network", errorCode: "too_many_redirects" });

  const article = extractArticle(html, current.toString());
  if (!article) return fail({ error: "extract_failed" });

  const content = withClipProvenance(current.toString(), article.markdown);
  if (content.length > CONTENT_MAX_CHARS) return fail({ error: "content_too_large" });
  const doc: Doc = createDoc({
    title: clipTitle(article.title),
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
    strategy: article.strategy,
  });
  return { result: { docId: row.id, title: row.title, duplicated: false } };
}