import { XMLParser } from "fast-xml-parser";
import TurndownService from "turndown";

/**
 * RSS 2.0 / Atom 订阅解析（批 6 A6，纯函数，零 IO）。
 *
 * B3：XML 交给成熟库 `fast-xml-parser`（零依赖、维护活跃），本文件只做两件事——
 * 把两种 feed 的字段归一，以及把条目正文里的 HTML 转成 Markdown（与文档载体一致）。
 *
 * 归一后的边界：单条目正文截断、条目数上限、相对链接按 feed 地址绝对化；
 * 拿不到 link / guid 的条目直接丢弃（没有幂等键就没有增量语义）。
 */

/** 一次同步最多取多少条（防超大 feed 一次灌爆收件箱）。 */
export const FEED_MAX_ITEMS = 50;
/** 单条目正文上限（字符）：超出截断并标注，完整原文仍可点来源链接。 */
export const FEED_ITEM_MAX_CHARS = 20_000;

export interface FeedItem {
  title: string;
  /** 条目原文地址（绝对化后）：既是出处，也是 `ingestInboxContent` 的幂等键。 */
  link: string;
  summary?: string;
  publishedAt?: number;
}

export interface ParsedFeed {
  title: string;
  items: FeedItem[];
}

export type FeedParseResult =
  | { ok: true; feed: ParsedFeed }
  | { ok: false; reason: "invalid_xml" | "unsupported_feed" | "empty" };

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  // 数字/布尔保持字符串：feed 里的 `<title>2024</title>` 不能变成 number。
  parseTagValue: false,
  processEntities: true,
});

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
});

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** 取节点文本：字符串 / 数字 / CDATA 对象 / 多段（取第一段）。 */
function textOf(node: unknown): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return textOf(node[0]);
  if (node && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (typeof record["#text"] === "string") return record["#text"];
    if (typeof record["@_href"] === "string") return record["@_href"];
  }
  return "";
}

/** 相对链接绝对化；坏链接原样返回（交给 ingest 的 URL 归一处理）。 */
function absoluteLink(link: string, baseUrl?: string): string {
  const raw = link.trim();
  if (!raw) return "";
  if (!baseUrl) return raw;
  try {
    return new URL(raw, baseUrl).toString();
  } catch {
    return raw;
  }
}

/** 看起来像 HTML 才走 turndown；纯文本原样返回（少一次解析）。 */
function normalizeBody(raw: string): string {
  const body = raw.trim();
  if (!body) return "";
  const looksHtml = /<\/?[a-z][\s\S]*>/i.test(body);
  let text = body;
  if (looksHtml) {
    try {
      text = turndown.turndown(body);
    } catch {
      text = body;
    }
  }
  if (text.length > FEED_ITEM_MAX_CHARS) {
    text = `${text.slice(0, FEED_ITEM_MAX_CHARS)}\n\n…（条目过长已截断，完整内容请看原文）`;
  }
  return text.trim();
}

/** RSS 2.0 的 item → FeedItem。 */
function rssItem(raw: unknown, baseUrl?: string): FeedItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const link = absoluteLink(textOf(item.link) || textOf(item.guid), baseUrl);
  if (!link) return null;
  const published = Date.parse(textOf(item.pubDate));
  return {
    title: textOf(item.title).trim(),
    link,
    summary: normalizeBody(textOf(item["content:encoded"]) || textOf(item.description)),
    ...(Number.isFinite(published) ? { publishedAt: published } : {}),
  };
}

/** Atom 的 entry → FeedItem（link 是带 href 属性的节点数组，优先 rel=alternate）。 */
function atomItem(raw: unknown, baseUrl?: string): FeedItem | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const links = asArray(entry.link) as Array<Record<string, unknown>>;
  const preferred =
    links.find((link) => !link["@_rel"] || link["@_rel"] === "alternate") ?? links[0];
  const href = preferred ? textOf(preferred) : "";
  const link = absoluteLink(href || textOf(entry.id), baseUrl);
  if (!link) return null;
  const published = Date.parse(textOf(entry.published) || textOf(entry.updated));
  return {
    title: textOf(entry.title).trim(),
    link,
    summary: normalizeBody(textOf(entry.content) || textOf(entry.summary)),
    ...(Number.isFinite(published) ? { publishedAt: published } : {}),
  };
}

/**
 * 解析 feed XML。`baseUrl` 用于相对链接绝对化（一般传最终抓取地址）。
 */
export function parseFeed(xml: string, options: { baseUrl?: string } = {}): FeedParseResult {
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "invalid_xml" };
  }
  if (!doc || typeof doc !== "object") return { ok: false, reason: "invalid_xml" };

  const rssChannel = (doc.rss as Record<string, unknown> | undefined)?.channel as
    | Record<string, unknown>
    | undefined;
  if (rssChannel) {
    const items = asArray(rssChannel.item)
      .map((item) => rssItem(item, options.baseUrl))
      .filter((item): item is FeedItem => item !== null)
      .slice(0, FEED_MAX_ITEMS);
    return finish(textOf(rssChannel.title), items);
  }

  const atomFeed = doc.feed as Record<string, unknown> | undefined;
  if (atomFeed) {
    const items = asArray(atomFeed.entry)
      .map((entry) => atomItem(entry, options.baseUrl))
      .filter((item): item is FeedItem => item !== null)
      .slice(0, FEED_MAX_ITEMS);
    return finish(textOf(atomFeed.title), items);
  }

  return { ok: false, reason: "unsupported_feed" };
}

function finish(title: string, items: FeedItem[]): FeedParseResult {
  if (items.length === 0) return { ok: false, reason: "empty" };
  return { ok: true, feed: { title: title.trim().slice(0, 120), items } };
}
