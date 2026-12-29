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
import {
  CLIP_FETCH_TIMEOUT_MS,
  CLIP_MAX_REDIRECTS,
  normalizeClipUrl,
  safeFetchBytes,
  type SafeFetchFailure,
} from "@/lib/wiki/safe-fetch";
import { localizeClipHtmlImages } from "@/lib/wiki/clip-images";
import { discardStagedAttachments, type StagedAttachment } from "@/lib/documents/attachments";
import type { ClipImageStats } from "@/lib/wiki/clip-images";

export { htmlToMarkdown } from "@/lib/wiki/markdown";
export {
  CLIP_FETCH_TIMEOUT_MS,
  CLIP_MAX_REDIRECTS,
  clipFetchFailure,
  isBlockedHost,
  isPrivateIp,
  normalizeClipUrl,
  readBoundedHtmlBytes,
} from "@/lib/wiki/safe-fetch";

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

export interface ClipResult {
  docId: string;
  title: string;
  duplicated: boolean;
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

/** 交互图/动画统计上限（只用于提示文案，不参与任何业务判定）。 */
export const MAX_EMBEDDED_HINT_COUNT = 99;

/**
 * 出处行 + 正文（两入口同一格式）。
 * 提取阶段统计到被丢弃的交互/嵌入节点（iframe/canvas/object/embed）时，在出处行后补一行
 * 克制的说明（不含假播放器/占位图），让用户知道 Markdown 没承载住、去原文看。
 */
export function withClipProvenance(
  url: string,
  markdown: string,
  date?: string,
  embeddedCount = 0,
): string {
  const count = Number.isFinite(embeddedCount)
    ? Math.max(0, Math.min(MAX_EMBEDDED_HINT_COUNT, Math.floor(embeddedCount)))
    : 0;
  const hint =
    count > 0
      ? `\n> 原文含 ${count} 个交互图或动画，Markdown 无法保留，请[查看原文](${url})`
      : "";
  return `${clipProvenanceLine(url, date)}${hint}\n\n${markdown}`;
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

/** 回退 A：Readability 选错节点时，直接取 <article> / <main> 的正文 HTML。 */
function extractFromMainElementSource(
  html: string,
  url: string,
): { title: string; html: string } | null {
  const { document } = parseHTML(html);
  unhideStreamedContent(document);
  const main = mainContentElement(document);
  if (!main) return null;
  for (const junk of Array.from(main.querySelectorAll(FALLBACK_DROP_SELECTOR))) junk.remove();
  if (textLengthOf(main) < MIN_EXTRACT_CHARS) return null;
  const title =
    (main.querySelector("h1")?.textContent ?? "").trim() || fallbackTitle(document, url);
  return { title, html: absolutizeFragmentUrls(main.innerHTML, url) };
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

/** 提取结果源：HTML 路径保留正文 HTML 供图片本地化后统一转 Markdown；JSON-LD 无 HTML。 */
export interface ExtractedArticleSource {
  title: string;
  strategy: ExtractStrategy;
  html?: string;
  markdown?: string;
  /** Readability 处理前在主容器（article/main，缺省 body）里数到的交互/嵌入节点数（已 clamp）。 */
  embeddedCount: number;
}

/**
 * 正文提取源（HTML 层）：linkedom 供 DOM，Readability（Firefox 阅读模式同款）提正文。
 * 三道加固：
 *   1. 先放行 Next.js 流式隐藏壳（见 unhideStreamedContent）；
 *   2. 质量闸门：结果过短或远小于原文 <article>/<main>，视为选错节点，
 *      依次回退「<article>/<main> 直接取」→「JSON-LD articleBody」；
 *   3. 相对 URL 绝对化后再交给后续（图片本地化 → htmlToMarkdown）。
 * 同时返回基线 markdown：用于正文长度预检与无图片场景免去二次转换。
 * 全部失败（SPA、登录墙）返回 null——不落空壳草稿。
 */
export function extractArticleSource(html: string, url: string): ExtractedArticleSource | null {
  try {
    const { document } = parseHTML(html);
    unhideStreamedContent(document);
    const baselineEl = mainContentElement(document);
    const baseline = baselineEl ? textLengthOf(baselineEl) : 0;
    const embeddedScope = baselineEl ?? document.body;
    const embeddedCount = embeddedScope
      ? Math.min(
          MAX_EMBEDDED_HINT_COUNT,
          Array.from(embeddedScope.querySelectorAll("iframe, canvas, object, embed")).length,
        )
      : 0;

    const article = new Readability(document as unknown as Document).parse();
    const articleText = (article?.textContent ?? "").trim();
    if (article?.content && !isWeakExtraction(articleText.length, baseline)) {
      const fragment = absolutizeFragmentUrls(article.content, url);
      const markdown = htmlToMarkdown(fragment);
      if (markdown) {
        const title = article.title?.trim() || fallbackTitle(document, url);
        return { title, html: fragment, markdown, strategy: "readability", embeddedCount };
      }
    }

    const fromMain = extractFromMainElementSource(html, url);
    if (fromMain) {
      const markdown = htmlToMarkdown(fromMain.html);
      if (markdown) {
        return {
          title: fromMain.title,
          html: fromMain.html,
          markdown,
          strategy: "article",
          embeddedCount,
        };
      }
    }
    const fromJsonLd = extractFromJsonLd(html, url);
    if (fromJsonLd) {
      return {
        title: fromJsonLd.title,
        markdown: fromJsonLd.markdown,
        strategy: "jsonld",
        embeddedCount,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** 旧纯函数入口（verify 与既有调用）：返回提取后的 Markdown。 */
export function extractArticle(html: string, url: string): ExtractedArticle | null {
  const source = extractArticleSource(html, url);
  if (!source) return null;
  const markdown = source.markdown ?? (source.html !== undefined ? htmlToMarkdown(source.html) : "");
  if (!markdown) return null;
  return { title: source.title, markdown, strategy: source.strategy };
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

  // 抓取：共用 safeFetch（每跳 SSRF 守卫 + 手动重定向 + 超时 + 字节上限 + 编码解码）。
  const fetched = await safeFetchBytes(normalized, {
    maxBytes: CLIP_HTML_MAX_BYTES,
    timeoutMs: CLIP_FETCH_TIMEOUT_MS,
    maxRedirects: CLIP_MAX_REDIRECTS,
    headers: {
      "user-agent": "Mozilla/5.0 (compatible; LoomClip/0.1)",
      accept: "text/html,application/xhtml+xml",
    },
    validateContentType: (contentType) =>
      contentType.includes("text/html") || contentType.includes("application/xhtml"),
  });
  if (!fetched.ok) return fail(safeFailureToClipFailure(fetched.failure));

  const finalUrl = fetched.finalUrl;
  const html = decodeHtmlBytes(fetched.bytes, fetched.contentType);
  const source = extractArticleSource(html, finalUrl);
  if (!source) return fail({ error: "extract_failed" });

  // 正文长度预检（在下载正文图片之前）：注定超限的页面不白下图片。
  const baseContent = withClipProvenance(
    finalUrl,
    source.markdown ?? "",
    undefined,
    source.embeddedCount,
  );
  if (baseContent.length > CONTENT_MAX_CHARS) return fail({ error: "content_too_large" });

  let markdown = source.markdown ?? "";
  let staged: StagedAttachment[] = [];
  let imageStats: ClipImageStats | undefined;
  if (source.html !== undefined) {
    const localized = await localizeClipHtmlImages(source.html);
    staged = localized.attachments;
    imageStats = localized.stats;
    if (localized.changed) markdown = htmlToMarkdown(localized.html);
  }

  const content = withClipProvenance(finalUrl, markdown, undefined, source.embeddedCount);
  if (content.length > CONTENT_MAX_CHARS) {
    await discardStagedAttachments(staged);
    return fail({ error: "content_too_large" });
  }

  const doc: Doc = createDoc({
    title: clipTitle(source.title),
    content,
    inbox: true,
    tags: [],
    sourceType: "clip",
    sourceUrl: finalUrl,
    externalId,
    fetchedAt: Date.now(),
  });

  let row: { id: string; title: string };
  try {
    // 文档与附件记录同事务：新建失败 / 并发 P2002 时一起回滚，避免留下孤立行。
    row = await prisma.$transaction(async (tx) => {
      const created = await tx.document.create({
        data: { ...docWriteData(doc), ownerId: ctx.ownerId },
        select: { id: true, title: true },
      });
      if (staged.length > 0) {
        await tx.documentAttachment.createMany({
          data: staged.map((attachment) => ({
            id: attachment.id,
            ownerId: ctx.ownerId,
            documentId: created.id,
            storageKey: attachment.storageKey,
            originalName: attachment.originalName,
            mime: attachment.mime,
            size: attachment.size,
            width: attachment.width ?? null,
            height: attachment.height ?? null,
            sha256: attachment.sha256 ?? null,
          })),
        });
      }
      return created;
    });
  } catch (e) {
    // 事务已回滚、附件行未落库：清掉本次已暂存的磁盘文件。
    await discardStagedAttachments(staged);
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

  const imageEvent =
    imageStats && imageStats.localized + imageStats.failed + imageStats.skipped > 0
      ? { images: imageStats }
      : {};
  logEvent("wiki.clip", {
    owner: ctx.ownerId.slice(0, 8),
    outcome: "ok",
    chars: content.length,
    strategy: source.strategy,
    ...imageEvent,
  });
  return { result: { docId: row.id, title: row.title, duplicated: false } };
}

function safeFailureToClipFailure(failure: SafeFetchFailure): ClipFailureDetail {
  switch (failure.error) {
    case "private_address":
      return { error: "private_address" };
    case "fetch_http":
      return {
        error: "fetch_http",
        ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
      };
    case "fetch_timeout":
      return { error: "fetch_timeout" };
    case "fetch_network":
      return {
        error: "fetch_network",
        ...(failure.errorCode !== undefined ? { errorCode: failure.errorCode } : {}),
      };
    case "too_large":
      return { error: "page_too_large" };
    case "unsupported_content_type":
      return { error: "not_html" };
  }
}