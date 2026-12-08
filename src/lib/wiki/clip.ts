import { lookup } from "node:dns/promises";

import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

import { logEvent } from "@/lib/observability";
import { createDoc, type Doc } from "@/lib/documents/types";
import { docWriteData } from "@/lib/db-mappers";
import { snapshotDocument } from "@/lib/documents/revisions";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { scheduleSemantics } from "@/lib/context/semantics";
import { contentHash } from "@/lib/wiki/content-hash";
import { IMPORT_FILE_MAX } from "@/lib/wiki/import-md";
import { prisma } from "@/lib/db";
import type { ToolExecContext } from "@/lib/extensions/types";

/**
 * 网页剪藏（docs/外部上下文源方案.md P0）：外部内容的进水口。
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
  | "fetch_failed"
  | "too_large"
  | "not_html"
  | "extract_failed";

/** 失败原因 → 可读报错与状态码（站内路由与外部投递端点共用一份口径）。 */
export const CLIP_FAILURE_MESSAGES: Record<ClipFailure, { message: string; status: number }> = {
  invalid_url: { message: "URL 不合法：只支持 http/https 的完整链接", status: 422 },
  private_address: { message: "拒绝抓取内网/本机地址", status: 403 },
  fetch_failed: { message: "抓取失败：网络错误、超时或对方拒绝访问", status: 502 },
  too_large: { message: "页面过大（超过 512K 字符），请手动摘录", status: 413 },
  not_html: { message: "该链接不是 HTML 页面（可能是文件下载或接口）", status: 422 },
  extract_failed: { message: "无法提取正文（可能是动态渲染或需要登录的页面）", status: 422 },
};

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

/** HTML → Markdown：atx 标题 / 围栏代码 / gfm 表格——结构保住才配进知识库。 */
export function htmlToMarkdown(html: string): string {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });
  td.use(gfm);
  return td.turndown(html).replace(/\n{3,}/g, "\n\n").trim();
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
async function assertPublicUrl(url: URL): Promise<ClipFailure | null> {
  if (isBlockedHost(url.hostname)) return "private_address";
  try {
    const addrs = await lookup(url.hostname, { all: true });
    if (addrs.some((a) => isPrivateIp(a.address))) return "private_address";
  } catch {
    return "fetch_failed";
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
): Promise<{ result: ClipResult } | { error: ClipFailure }> {
  const fail = (error: ClipFailure) => {
    logEvent("wiki.clip", { owner: ctx.ownerId.slice(0, 8), outcome: "error", reason: error });
    return { error };
  };

  const normalized = normalizeClipUrl(rawUrl);
  if (!normalized) return fail("invalid_url");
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
    } catch {
      return fail("fetch_failed");
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      const next = location ? normalizeClipUrl(new URL(location, current).toString()) : null;
      if (!next) return fail("fetch_failed");
      current = new URL(next);
      continue;
    }
    if (!res.ok) return fail("fetch_failed");
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
      return fail("not_html");
    }
    try {
      html = await res.text();
    } catch {
      return fail("fetch_failed");
    }
    break;
  }
  if (html === null) return fail("fetch_failed");
  if (html.length > IMPORT_FILE_MAX) return fail("too_large");

  const article = extractArticle(html, current.toString());
  if (!article) return fail("extract_failed");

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
    return fail("fetch_failed");
  }

  await snapshotDocument(row.id, "剪藏", ctx.ownerId);
  scheduleSemantics(row.id, 0);
  await syncDocumentLinks(row.id, ctx.ownerId, doc.content);

  logEvent("wiki.clip", {
    owner: ctx.ownerId.slice(0, 8),
    outcome: "ok",
    chars: content.length,
  });
  return { result: { docId: row.id, title: row.title, duplicated: false } };
}