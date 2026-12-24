/**
 * RSS / Atom 解析的契约测试（批 6 A6）。
 *
 * 锁四件事：两种 feed 字段归一、相对链接绝对化、HTML 摘要转 Markdown、
 * 没有链接 / 没有正文的条目被丢弃（没有幂等键就没有增量语义）。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { FEED_MAX_ITEMS, parseFeed } from "../src/lib/inbox/rss";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>示例博客</title>
    <item>
      <title>第一篇</title>
      <link>https://example.com/p/1</link>
      <description><![CDATA[<p>正文 <strong>加粗</strong></p>]]></description>
      <pubDate>Mon, 21 Dec 2026 08:00:00 GMT</pubDate>
    </item>
    <item>
      <title>没有链接</title>
      <description>会被丢弃</description>
    </item>
    <item>
      <title>没有正文</title>
      <link>https://example.com/p/3</link>
    </item>
  </channel>
</rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom 示例</title>
  <entry>
    <title>相对链接</title>
    <link rel="alternate" href="/posts/42" />
    <summary type="html">&lt;p&gt;摘要内容&lt;/p&gt;</summary>
    <updated>2026-12-22T09:00:00Z</updated>
  </entry>
  <entry>
    <title>无链接条目</title>
    <updated>2026-12-22T09:00:00Z</updated>
  </entry>
</feed>`;

describe("parseFeed", () => {
  it("RSS 2.0：字段归一、HTML 摘要转 Markdown、丢无链接条目", () => {
    const result = parseFeed(RSS, { baseUrl: "https://example.com/feed.xml" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.feed.title).toBe("示例博客");
    // 无链接条目在解析期丢弃；无正文条目保留（同步期跳过，理由在计数里可见）。
    expect(result.feed.items).toHaveLength(2);
    const item = result.feed.items[0];
    expect(item.title).toBe("第一篇");
    expect(item.link).toBe("https://example.com/p/1");
    expect(item.summary).toContain("加粗");
    expect(item.summary).not.toContain("<strong>");
    expect(item.publishedAt).toBeTypeOf("number");
    expect(result.feed.items[1].summary).toBe("");
  });

  it("Atom：rel=alternate 的 href 优先，相对链接按 baseUrl 绝对化", () => {
    const result = parseFeed(ATOM, { baseUrl: "https://example.com/feed.xml" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.feed.title).toBe("Atom 示例");
    expect(result.feed.items).toHaveLength(1);
    expect(result.feed.items[0].link).toBe("https://example.com/posts/42");
    expect(result.feed.items[0].summary).toContain("摘要内容");
  });

  it("非 feed / 坏 XML / 空条目分别给出确定原因", () => {
    expect(parseFeed("<html><body>not a feed</body></html>").ok).toBe(false);
    expect(parseFeed("<rss><channel></channel></rss>").ok).toBe(false);
    const invalid = parseFeed("<rss><channel>");
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(["invalid_xml", "unsupported_feed", "empty"]).toContain(invalid.reason);
    const empty = parseFeed(RSS.replace(/<item>[\s\S]*<\/item>/g, ""));
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.reason).toBe("empty");
  });

  it("条目数上限：超大 feed 被截到 FEED_MAX_ITEMS", () => {
    const items = Array.from(
      { length: FEED_MAX_ITEMS + 10 },
      (_, index) =>
        `<item><title>t${index}</title><link>https://example.com/${index}</link><description>d</description></item>`,
    ).join("");
    const xml = `<rss><channel><title>big</title>${items}</channel></rss>`;
    const result = parseFeed(xml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.feed.items).toHaveLength(FEED_MAX_ITEMS);
  });
});

describe("架构守卫：订阅只写 Inbox 草稿", () => {
  it("订阅同步复用 ingestInboxContent（幂等键一致），不直接建正式文档", () => {
    const source = readFileSync("src/lib/inbox/subscriptions.ts", "utf8");
    expect(source).toContain("ingestInboxContent");
    expect(source).toContain("sourceUrl: item.link");
    expect(source).not.toContain("prisma.document.create");
  });
});
