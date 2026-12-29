import { randomUUID } from "node:crypto";
import { parseHTML } from "linkedom";

import {
  attachmentUrl,
  saveAttachment,
  validateImageUpload,
  type AttachmentExt,
  type StagedAttachment,
} from "@/lib/documents/attachments";
import {
  CLIP_IMAGE_CONCURRENCY,
  CLIP_IMAGE_MAX_BYTES,
  CLIP_IMAGE_MAX_COUNT,
  CLIP_IMAGE_TIMEOUT_MS,
  CLIP_IMAGE_TOTAL_BUDGET_MS,
  CLIP_IMAGE_TOTAL_MAX_BYTES,
} from "@/lib/limits";
import { CLIP_MAX_REDIRECTS, safeFetchBytes } from "@/lib/wiki/safe-fetch";
import { readImageSize } from "@/lib/media/image-meta";

/**
 * 剪藏正文图片本地化（网页剪藏整体优化方案 §6.3 方案 A）。
 *
 * 解决的是源站 `Cross-Origin-Resource-Policy: same-origin` / 防盗链 / 外链失效导致的死图：
 * 提取后的正文 HTML 里每张 http(s) `<img>` 下载进站内附件（`data/uploads/` + 后续同事务
 * 建 `DocumentAttachment`），把 `src` 改写为 `/api/attachments/<id>`，再交给唯一
 * `htmlToMarkdown`。在 HTML/DOM 层改写而不是对 Markdown 做正则：不会误改代码围栏里的
 * `![alt](url)` 示例，也不会漏掉链接图 / URL 带括号的图。
 *
 * 边界：单图 / 单篇数量 / 总字节 / 并发 / 单图超时 / 整篇总预算全部有界；超限或失败的
 * 图片保留原始 URL（诚实降级），并计入 `stats.skipped` / `stats.failed`，不允许静默。
 */

export type ClipImageFailureReason =
  | "image_fetch_failed"
  | "image_too_large"
  | "image_type_rejected"
  | "image_skipped_limit"
  | "image_store_failed";

export interface ClipImageStats {
  localized: number;
  failed: number;
  skipped: number;
  reasons?: Partial<Record<ClipImageFailureReason, number>>;
}

export interface ClipImageLimits {
  maxCount: number;
  maxImageBytes: number;
  totalMaxBytes: number;
  concurrency: number;
  perImageTimeoutMs: number;
  totalBudgetMs: number;
}

export const CLIP_IMAGE_LIMITS: ClipImageLimits = {
  maxCount: CLIP_IMAGE_MAX_COUNT,
  maxImageBytes: CLIP_IMAGE_MAX_BYTES,
  totalMaxBytes: CLIP_IMAGE_TOTAL_MAX_BYTES,
  concurrency: CLIP_IMAGE_CONCURRENCY,
  perImageTimeoutMs: CLIP_IMAGE_TIMEOUT_MS,
  totalBudgetMs: CLIP_IMAGE_TOTAL_BUDGET_MS,
};

export type ClipImageDownload =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: ClipImageFailureReason };

export interface ClipImageDeps {
  download: (url: string, maxBytes: number, timeoutMs: number) => Promise<ClipImageDownload>;
  store: (bytes: Uint8Array, ext: AttachmentExt) => Promise<{ storageKey: string; sha256: string }>;
  newId: () => string;
  now?: () => number;
}

export interface LocalizeHtmlImagesResult {
  html: string;
  changed: boolean;
  attachments: StagedAttachment[];
  stats: ClipImageStats;
}

/** URL 级本地化结果（HTML 与 Markdown 两个入口共用）。 */
export interface LocalizeImageUrlsResult {
  replacements: Map<string, string>;
  attachments: StagedAttachment[];
  stats: ClipImageStats;
}

function emptyStats(): ClipImageStats {
  return { localized: 0, failed: 0, skipped: 0 };
}

function addReason(stats: ClipImageStats, reason: ClipImageFailureReason, count = 1): void {
  if (count <= 0) return;
  if (!stats.reasons) stats.reasons = {};
  stats.reasons[reason] = (stats.reasons[reason] ?? 0) + count;
}

/**
 * markdown 图片：`![alt](http(s)://…)`，允许 URL 后跟 title。
 * 只匹配 http(s)——站内附件路径与 data URL 不需要本地化。
 */
const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(\s*(https?:\/\/[^)\s]+)((?:\s+"[^"]*")?\s*)\)/g;

/** 收集正文 HTML 里可本地化的图片 URL（http/https，按出现顺序去重）。 */export function collectHtmlImageUrls(html: string): string[] {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const img of Array.from(document.querySelectorAll("img[src]"))) {
    const src = img.getAttribute("src")?.trim() ?? "";
    if (!/^https?:\/\//i.test(src)) continue;
    if (seen.has(src)) continue;
    seen.add(src);
    urls.push(src);
  }
  return urls;
}

/** 按 URL → 附件路径映射改写正文 HTML 的 `<img src>`；不改非图片节点与懒加载属性。 */
export function rewriteHtmlImages(html: string, replacements: Map<string, string>): string {
  if (replacements.size === 0) return html;
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  for (const img of Array.from(document.querySelectorAll("img[src]"))) {
    const src = img.getAttribute("src")?.trim() ?? "";
    const next = replacements.get(src);
    if (next) img.setAttribute("src", next);
  }
  return document.body?.innerHTML ?? html;
}

/** 附件原始文件名：取 URL 路径最后一段（天然排除 query/hash），解码、去控制字符并截断。 */
export function clipImageOriginalName(url: string): string {
  try {
    const segment = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      // 非法百分号编码：保留原段。
    }
    const cleaned = decoded.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    return (cleaned || "image").slice(0, 200);
  } catch {
    return "image";
  }
}

/** 图片本地化核心（IO 依赖可注入，便于纯逻辑测试）：逐张下载 → 落盘 → 记映射。 */
export async function localizeImageUrlsWith(
  urls: readonly string[],
  deps: ClipImageDeps,
  limits: ClipImageLimits = CLIP_IMAGE_LIMITS,
): Promise<LocalizeImageUrlsResult> {
  const stats = emptyStats();
  const unique = [...new Set(urls)];
  if (unique.length === 0) {
    return { replacements: new Map(), attachments: [], stats };
  }
  const now = deps.now ?? Date.now;
  const candidates = unique.slice(0, limits.maxCount);
  const overflow = unique.length - candidates.length;
  if (overflow > 0) {
    stats.skipped += overflow;
    addReason(stats, "image_skipped_limit", overflow);
  }

  const deadline = now() + limits.totalBudgetMs;
  let storedBytes = 0;
  let cursor = 0;
  const attachments: StagedAttachment[] = [];
  const replacements = new Map<string, string>();

  const processOne = async (url: string): Promise<void> => {
    if (now() >= deadline) {
      stats.skipped += 1;
      addReason(stats, "image_skipped_limit");
      return;
    }
    const timeoutMs = Math.max(1, Math.min(limits.perImageTimeoutMs, deadline - now()));
    const downloaded = await deps.download(url, limits.maxImageBytes, timeoutMs);
    if (!downloaded.ok) {
      if (downloaded.reason === "image_skipped_limit") stats.skipped += 1;
      else stats.failed += 1;
      addReason(stats, downloaded.reason);
      return;
    }
    const size = downloaded.bytes.byteLength;
    if (storedBytes + size > limits.totalMaxBytes) {
      stats.skipped += 1;
      addReason(stats, "image_skipped_limit");
      return;
    }
    // 先占预算再 await 落盘，避免并发 worker 同时通过检查把总字节顶穿。
    storedBytes += size;
    const validation = validateImageUpload(downloaded.bytes, size);
    if (!validation.ok) {
      storedBytes -= size;
      stats.failed += 1;
      addReason(stats, "image_type_rejected");
      return;
    }
    const id = deps.newId();
    try {
      const stored = await deps.store(downloaded.bytes, validation.ext);
      // 尺寸只用于画廊占位：解析失败留空，不影响本地化结果。
      const dims = await readImageSize(downloaded.bytes);
      attachments.push({
        id,
        storageKey: stored.storageKey,
        sha256: stored.sha256,
        originalName: clipImageOriginalName(url),
        mime: validation.mime,
        size,
        width: dims?.width ?? null,
        height: dims?.height ?? null,
      });
      replacements.set(url, attachmentUrl(id));
      stats.localized += 1;
    } catch {
      storedBytes -= size;
      stats.failed += 1;
      addReason(stats, "image_store_failed");
    }
  };

  const workerCount = Math.min(limits.concurrency, candidates.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      for (;;) {
        const index = cursor++;
        if (index >= candidates.length) return;
        await processOne(candidates[index]);
      }
    }),
  );

  return { replacements, attachments, stats };
}

/** 图片本地化核心（HTML 版）：把正文 HTML 里的图片换成附件路径。 */
export async function localizeHtmlImagesWith(
  html: string,
  deps: ClipImageDeps,
  limits: ClipImageLimits = CLIP_IMAGE_LIMITS,
): Promise<LocalizeHtmlImagesResult> {
  const urls = collectHtmlImageUrls(html);
  if (urls.length === 0) {
    return { html, changed: false, attachments: [], stats: emptyStats() };
  }
  const { replacements, attachments, stats } = await localizeImageUrlsWith(urls, deps, limits);
  return {
    html: rewriteHtmlImages(html, replacements),
    changed: replacements.size > 0,
    attachments,
    stats,
  };
}

/** 真实 IO 依赖（SSRF 守卫 + 有界抓取 + 魔数校验 + 落盘暂存）。 */
export function clipImageDeps(): ClipImageDeps {
  return {
    download: async (url, maxBytes, timeoutMs) => {
      const res = await safeFetchBytes(url, {
        maxBytes,
        timeoutMs,
        maxRedirects: CLIP_MAX_REDIRECTS,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; LoomClip/0.1)",
          // 显式只接受四种位图：避免源站内容协商返回 AVIF 等附件白名单不认的格式。
          accept: "image/png,image/jpeg,image/gif,image/webp,*/*;q=0.5",
        },
      });
      if (!res.ok) {
        if (res.failure.error === "too_large") return { ok: false, reason: "image_too_large" };
        return { ok: false, reason: "image_fetch_failed" };
      }
      return { ok: true, bytes: res.bytes };
    },
    store: saveAttachment,
    newId: () => randomUUID(),
    now: Date.now,
  };
}

/**
 * 真实 IO 包装：SSRF 守卫 + 有界抓取（共享 safeFetch）+ 魔数校验 + 落盘暂存。
 * 环境变量 `LOOM_CLIP_LOCALIZE_IMAGES=0` 时整体停用（异常回退开关，默认开启）。
 */
export async function localizeClipHtmlImages(
  html: string,
  limits: ClipImageLimits = CLIP_IMAGE_LIMITS,
): Promise<LocalizeHtmlImagesResult> {
  if (process.env.LOOM_CLIP_LOCALIZE_IMAGES === "0") {
    return { html, changed: false, attachments: [], stats: emptyStats() };
  }
  return localizeHtmlImagesWith(html, clipImageDeps(), limits);
}

/**
 * URL 级真实 IO 入口：给**存量文档回填**用（正文是 markdown，不是 HTML）。
 *
 * 只负责"下载 + 落盘 + 映射"，正文怎么改由调用方决定（`rewriteMarkdownImages`）；
 * 与剪藏主链路共用同一份预算、SSRF 守卫与 `LOOM_CLIP_LOCALIZE_IMAGES` 开关。
 */
export async function localizeClipImageUrls(
  urls: readonly string[],
  limits: ClipImageLimits = CLIP_IMAGE_LIMITS,
): Promise<LocalizeImageUrlsResult> {
  if (process.env.LOOM_CLIP_LOCALIZE_IMAGES === "0") {
    return { replacements: new Map(), attachments: [], stats: emptyStats() };
  }
  return localizeImageUrlsWith(urls, clipImageDeps(), limits);
}

/** markdown 图片语法里可本地化的 http(s) URL（按出现顺序去重；代码围栏内不算）。 */
export function collectMarkdownImageUrls(markdown: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const line of outsideFences(markdown)) {
    for (const match of line.matchAll(MARKDOWN_IMAGE_RE)) {
      const url = match[2];
      if (seen.has(url)) continue;
      seen.add(url);
      urls.push(url);
    }
  }
  return urls;
}

/**
 * 把 markdown 里命中的图片 URL 换成附件路径（未命中的保留原样）。
 *
 * 逐行处理并跳过 ``` / ~~~ 围栏：正文里贴的"图片语法示例"不能被当成真图片改写。
 */
export function rewriteMarkdownImages(
  markdown: string,
  replacements: Map<string, string>,
): string {
  if (replacements.size === 0) return markdown;
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      return line.replace(MARKDOWN_IMAGE_RE, (whole, alt: string, url: string, tail: string) => {
        const next = replacements.get(url);
        return next ? `![${alt}](${next}${tail})` : whole;
      });
    })
    .join("\n");
}

/** 围栏外的行（简化状态机：只按 ``` / ~~~ 行切换，够覆盖正文里的示例块）。 */
function outsideFences(markdown: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) out.push(line);
  }
  return out;
}
