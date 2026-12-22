/**
 * 网页剪藏 P0 的守卫（docs/05-对话与Agent/外部上下文源方案.md §5.4）。
 *
 *   npx vitest run verify/wiki-clip.test.ts
 *
 * 锁三件事：
 *   1. 纯函数语义：URL 规范化（幂等键的输入）/ 私网判定（SSRF 防护）/
 *      正文提取与 HTML→Markdown（结构保住才配进知识库）；
 *   2. 落库管线静态扫描：Inbox 草稿（防退化的闸）、复用 import 同款管线、
 *      无旁路写入、失败路径全部留痕（wiki.clip 事件）；
 *   3. 接线：路由鉴权、/docs 入口、列表与阅读页的出处徽标。
 */
import { readFileSync } from "node:fs";

import { parseHTML } from "linkedom";

import { check } from "./_harness";
import {
  CLIP_FETCH_TIMEOUT_MS,
  CLIP_MAX_REDIRECTS,
  clipExternalId,
  clipFailureResponse,
  clipFetchFailure,
  decodeHtmlBytes,
  detectHtmlCharset,
  extractArticle,
  extractArticleSource,
  htmlToMarkdown,
  isBlockedHost,
  isPrivateIp,
  normalizeClipUrl,
  readBoundedHtmlBytes,
  unhideStreamedContent,
  withClipProvenance,
} from "../src/lib/wiki/clip";
import {
  CLIP_HTML_MAX_BYTES,
  CONTENT_MAX_CHARS,
  INBOX_HTML_MAX_CHARS,
} from "../src/lib/limits";

/* ── 1. URL 规范化与幂等键 ─────────────────────────────────── */

check("规范化：去 fragment", normalizeClipUrl("https://a.com/post#section") === "https://a.com/post");
check("规范化：host 小写", normalizeClipUrl("https://EXAMPLE.com/Post") === "https://example.com/Post");
check("规范化：去 https 默认端口", normalizeClipUrl("https://a.com:443/x") === "https://a.com/x");
check("规范化：去 http 默认端口", normalizeClipUrl("http://a.com:80/x") === "http://a.com/x");
check("规范化：非默认端口保留", normalizeClipUrl("https://a.com:8443/x") === "https://a.com:8443/x");
check("规范化：去路径尾斜杠", normalizeClipUrl("https://a.com/post/") === "https://a.com/post");
check("规范化：根路径不吞", normalizeClipUrl("https://a.com/") === "https://a.com/");
check("规范化：query 原样保留（可能是内容的一部分）", normalizeClipUrl("https://a.com/s?q=loom&p=2") === "https://a.com/s?q=loom&p=2");
check("规范化：拒绝 javascript:", normalizeClipUrl("javascript:alert(1)") === null);
check("规范化：拒绝 file:", normalizeClipUrl("file:///etc/passwd") === null);
check("规范化：拒绝 ftp", normalizeClipUrl("ftp://a.com/x") === null);
check("规范化：拒绝垃圾串", normalizeClipUrl("not a url") === null);
check("规范化：首尾空白容忍", normalizeClipUrl("  https://a.com/x  ") === "https://a.com/x");

const idA = clipExternalId(normalizeClipUrl("https://a.com/post#x")!);
const idB = clipExternalId(normalizeClipUrl("https://A.com/post/")!);
check("幂等键：规范化后同 URL 同键", idA === idB && idA.length === 16);
check("幂等键：不同 URL 不同键", clipExternalId("https://a.com/other") !== idA);

/* ── 2. SSRF 防护 ──────────────────────────────────────────── */

check("私网 IPv4：10 段", isPrivateIp("10.0.0.1"));
check("私网 IPv4：127 环回", isPrivateIp("127.0.0.1"));
check("私网 IPv4：192.168 段", isPrivateIp("192.168.1.1"));
check("私网 IPv4：172.16–31 段", isPrivateIp("172.16.0.1") && isPrivateIp("172.31.255.255"));
check("私网 IPv4：172.32 不算", !isPrivateIp("172.32.0.1"));
check("私网 IPv4：169.254 链路本地", isPrivateIp("169.254.1.1"));
check("私网 IPv4：0.0.0.0", isPrivateIp("0.0.0.0"));
check("私网 IPv4：100.64–127 CGNAT", isPrivateIp("100.64.0.1") && !isPrivateIp("100.128.0.1"));
check("公网 IPv4 放行", !isPrivateIp("8.8.8.8") && !isPrivateIp("93.184.216.34"));
check("私网 IPv6：环回 / 未指定", isPrivateIp("::1") && isPrivateIp("::"));
check("私网 IPv6：ULA / 链路本地", isPrivateIp("fc00::1") && isPrivateIp("fd12::1") && isPrivateIp("fe80::1"));
check("IPv4-mapped IPv6 按 v4 判", isPrivateIp("::ffff:10.0.0.1") && !isPrivateIp("::ffff:8.8.8.8"));

check("主机黑名单：localhost 及变体", isBlockedHost("localhost") && isBlockedHost("sub.localhost") && isBlockedHost("x.local") && isBlockedHost("db.internal"));
check("主机黑名单：IP 字面量走私网判定", isBlockedHost("127.0.0.1") && isBlockedHost("[::1]"));
check("主机黑名单：公网域名与 IP 放行", !isBlockedHost("example.com") && !isBlockedHost("8.8.8.8"));

check("抓取有界：超时与重定向上限都是正常数", CLIP_FETCH_TIMEOUT_MS === 10_000 && CLIP_MAX_REDIRECTS === 3);

/* ── 2.5 失败分档与响应映射 ────────────────────────────────── */

const rejected = clipFailureResponse({ error: "fetch_http", httpStatus: 444 });
check(
  "HTTP 444：拒绝访问 + 引导扩展",
  rejected.message.includes("HTTP 444") &&
    rejected.message.includes("浏览器扩展") &&
    rejected.status === 502,
);
const notFound = clipFailureResponse({ error: "fetch_http", httpStatus: 404 });
check(
  "HTTP 404：页面不存在且不引导扩展（死链接与出口 IP 无关）",
  notFound.message.includes("页面不存在") &&
    !notFound.message.includes("扩展") &&
    notFound.status === 502,
);
check(
  "HTTP 410：同 404 口径",
  clipFailureResponse({ error: "fetch_http", httpStatus: 410 }).message.includes("页面不存在"),
);
const rateLimited = clipFailureResponse({ error: "fetch_http", httpStatus: 429 });
check(
  "HTTP 429：限流文案且不引导扩展",
  rateLimited.message.includes("限流") && !rateLimited.message.includes("扩展"),
);
check(
  "HTTP 5xx：目标站暂时不可用",
  clipFailureResponse({ error: "fetch_http", httpStatus: 502 }).message.includes("暂时不可用"),
);
check(
  "超时：文案带秒数、状态 504",
  clipFailureResponse({ error: "fetch_timeout" }).message.includes("10 秒") &&
    clipFailureResponse({ error: "fetch_timeout" }).status === 504,
);
check(
  "网络错误带系统码（e.cause.code）",
  clipFailureResponse({ error: "fetch_network", errorCode: "ECONNRESET" }).message ===
    "网络错误（ECONNRESET）",
);
check(
  "DNS 错误码：域名解析失败",
  clipFailureResponse({ error: "fetch_network", errorCode: "ENOTFOUND" }).message.includes(
    "域名解析失败",
  ),
);
check(
  "重定向结构码与 DNS 兜底码有可读文案",
  clipFailureResponse({ error: "fetch_network", errorCode: "redirect_invalid" }).message.includes(
    "重定向",
  ) &&
    clipFailureResponse({ error: "fetch_network", errorCode: "too_many_redirects" }).message.includes(
      "重定向",
    ) &&
    clipFailureResponse({ error: "fetch_network", errorCode: "dns_lookup_failed" }).message.includes(
      "域名解析失败",
    ),
);
check(
  "无详情时回退基础文案",
  clipFailureResponse({ error: "fetch_network" }).message === "网络错误",
);
check(
  "建稿失败不再错报抓取失败",
  clipFailureResponse({ error: "save_failed" }).status === 500 &&
    clipFailureResponse({ error: "save_failed" }).message.includes("保存草稿失败"),
);

const timeoutErr = Object.assign(new Error("timeout"), { name: "TimeoutError" });
check(
  "clipFetchFailure：TimeoutError → fetch_timeout",
  clipFetchFailure(timeoutErr).error === "fetch_timeout" &&
    clipFetchFailure(timeoutErr).errorCode === undefined,
);
const resetErr = Object.assign(new TypeError("fetch failed"), {
  cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
});
check(
  "clipFetchFailure：系统错误码取 e.cause.code",
  clipFetchFailure(resetErr).error === "fetch_network" &&
    clipFetchFailure(resetErr).errorCode === "ECONNRESET",
);
const aggregateErr = Object.assign(new TypeError("fetch failed"), {
  cause: Object.assign(new Error("agg"), {
    errors: [
      Object.assign(new Error("x"), { code: "EAI_AGAIN" }),
      Object.assign(new Error("y"), { code: "ENOTFOUND" }),
    ],
  }),
});
check(
  "clipFetchFailure：AggregateError 取 errors[].code",
  clipFetchFailure(aggregateErr).errorCode === "EAI_AGAIN",
);
const bareErr = new TypeError("fetch failed");
check(
  "clipFetchFailure：无错误码仍归 fetch_network",
  clipFetchFailure(bareErr).error === "fetch_network" && clipFetchFailure(bareErr).errorCode === undefined,
);

/* ── 2.6 阈值分层：字节上限、正文上限、编码与有界读取 ─────────── */

check(
  "限额单一来源：抓取页 5MB / inbox HTML 2M / 正文 512K 不变",
  CLIP_HTML_MAX_BYTES === 5 * 1024 * 1024 &&
    INBOX_HTML_MAX_CHARS === 2 * 1024 * 1024 &&
    CONTENT_MAX_CHARS === 512 * 1024,
);

const pageTooLarge = clipFailureResponse({ error: "page_too_large" });
check(
  "page_too_large：413，文案说明 5MB 并引导扩展剪藏正文",
  pageTooLarge.status === 413 &&
    pageTooLarge.message.includes("5MB") &&
    pageTooLarge.message.includes("扩展"),
);
const contentTooLarge = clipFailureResponse({ error: "content_too_large" });
check(
  "content_too_large：413，文案提示正文超过 512K 请手动摘录",
  contentTooLarge.status === 413 &&
    contentTooLarge.message.includes("512K") &&
    contentTooLarge.message.includes("手动摘录"),
);

const gbkBytes = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
check("charset：Content-Type 的 charset 优先且 gbk 归一为 gb18030", detectHtmlCharset("text/html; charset=GBK", gbkBytes) === "gb18030");
check(
  "charset：GBK 字节按 header 正确解码为中文",
  decodeHtmlBytes(gbkBytes, "text/html; charset=gbk") === "中文",
);
const metaGbk = new Uint8Array([
  ...new TextEncoder().encode('<html><head><meta charset="gb2312"></head><body>'),
  ...gbkBytes,
  ...new TextEncoder().encode("</body></html>"),
]);
check(
  "charset：无 header 时从 <meta charset> 嗅探（gb2312 按 gb18030 解码）",
  decodeHtmlBytes(metaGbk, "text/html").includes("中文"),
);
check(
  "charset：默认 utf-8，未知编码标签回退 utf-8 不抛错",
  decodeHtmlBytes(new TextEncoder().encode("中文"), "text/html") === "中文" &&
    decodeHtmlBytes(new TextEncoder().encode("中文"), "text/html; charset=not-a-real-charset") === "中文",
);

const declaredTooLarge = new Response("ok", { headers: { "content-length": String(CLIP_HTML_MAX_BYTES + 1) } });
check(
  "有界读取：Content-Length 超上限直接失败（不读体）",
  (await readBoundedHtmlBytes(declaredTooLarge, CLIP_HTML_MAX_BYTES)) === null,
);
const streamingOk = new Response(
  new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("ab"));
      controller.enqueue(new TextEncoder().encode("cd"));
      controller.close();
    },
  }),
);
const okBytes = await readBoundedHtmlBytes(streamingOk, 4);
check(
  "有界读取：分块累计不超限时完整拼回字节",
  okBytes !== null && new TextDecoder().decode(okBytes) === "abcd",
);
const streamingTooLarge = new Response(
  new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(5));
      controller.enqueue(new Uint8Array(5));
      controller.close();
    },
  }),
);
check(
  "有界读取：流式累计超过上限立即中止并返回 null",
  (await readBoundedHtmlBytes(streamingTooLarge, 8)) === null,
);
const compressedHeader = new Response(
  new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(20));
      controller.close();
    },
  }),
  { headers: { "content-length": "10" } },
);
check(
  "有界读取：Content-Length（压缩后）偏小但解压后超限 → 流式中止",
  (await readBoundedHtmlBytes(compressedHeader, 15)) === null,
);

/* ── 3. 正文提取与 Markdown 转换 ───────────────────────────── */

const ARTICLE_HTML = `<!doctype html><html><head><title>测试文章</title></head><body>
<nav>导航栏噪声</nav>
<article>
<h1>织机的三个结论</h1>
<p>第一个结论：上下文编译一次之后越用越值钱，这是智库与传统检索库的分界线，值得单独写一段来说清楚它的含义与边界。</p>
<p>第二个结论：入口漏斗比数量限制更能防止知识库退化，外来内容先沉淀后判断，签收之前对 AI 不存在。</p>
<table><thead><tr><th>做法</th><th>成本</th></tr></thead><tbody><tr><td>剪藏</td><td>低</td></tr></tbody></table>
<pre><code>const loom = 1;</code></pre>
</article>
<footer>页脚噪声</footer>
</body></html>`;

const extracted = extractArticle(ARTICLE_HTML, "https://example.com/post");
check("提取：拿到标题", extracted?.title === "织机的三个结论" || extracted?.title === "测试文章");
check("提取：正文含两个结论", Boolean(extracted?.markdown.includes("第一个结论") && extracted?.markdown.includes("第二个结论")));
check("提取：gfm 表格结构保住", Boolean(extracted?.markdown.includes("| 做法 | 成本 |")));
check("提取：代码转围栏", Boolean(extracted?.markdown.includes("```")));
check("提取：标题转 atx", Boolean(extracted?.markdown.includes("# ")));

check("提取：空壳页面（SPA）返回 null", extractArticle("<html><body><div id='root'></div></body></html>", "https://a.com/") === null);
check("提取：正文过短返回 null", extractArticle("<html><body><p>太短</p></body></html>", "https://a.com/") === null);
const badExtract = extractArticle("<<<not html>>>", "https://a.com/");
check("提取：坏 HTML 不抛错（降级 null 或正常结果）", badExtract === null || typeof badExtract === "object");

const md = htmlToMarkdown("<h2>标题</h2><ul><li>甲</li><li>乙</li></ul>");
check("转换：atx 标题 + 短横列表", md.includes("## 标题") && md.includes("-   甲"));
check("转换：压缩三连以上空行", !htmlToMarkdown("<p>a</p><p></p><p></p><p>b</p>").includes("\n\n\n"));

/* ── 3.2 真实结构 fixture：图注拆段 / 脚本样式移除 / 代码块语言边界 ── */

// 复刻 explainx 真实结构：<p><span class="blog-figure"><img><span>图注</span></span></p>
const EXPLAINX_FIGURE_FIXTURE =
  '<p><span class="blog-figure"><img src="/images/blog-library/research-peer-review.webp" alt="Two lenses inspecting a research sheet" loading="lazy" decoding="async" width="1536" height="1024"><span class="mt-2 block text-center text-sm italic leading-snug text-muted-foreground">Two lenses inspecting a research sheet, an image for ICLR 2027 submission checks and peer review</span></span></p>';
const explainxMd = htmlToMarkdown(EXPLAINX_FIGURE_FIXTURE);
check(
  "真实 fixture（explainx blog-figure）：图片与图注拆成两段，不粘连",
  explainxMd.includes(")\n\nTwo lenses inspecting") &&
    !explainxMd.includes(")Two lenses inspecting"),
  JSON.stringify(explainxMd),
);
check(
  "figure/figcaption 标准结构仍为独立段落",
  htmlToMarkdown(
    '<figure><img src="https://x/a.png" alt="A"><figcaption>Cap text</figcaption></figure>',
  ) === "![A](https://x/a.png)\n\nCap text",
);
check(
  "p 内 img 直接跟文字时拆段（<p><img>caption</p>）",
  htmlToMarkdown('<p><img src="https://x/a.png" alt="A">Cap text</p>') ===
    "![A](https://x/a.png)\n\nCap text",
);
const afterTextMd = htmlToMarkdown(
  '<p>正文先出现 <img src="https://x/a.png" alt="A"> 后面的文字</p>',
);
check(
  "图片前有正文时保持行内，不误拆",
  afterTextMd.includes("正文先出现 ![A](https://x/a.png) 后面的文字"),
  JSON.stringify(afterTextMd),
);
const logoMd = htmlToMarkdown(
  '<p><a href="/"><img src="/a.webp" alt=""><img src="/b.webp" alt=""><span>explainx.ai</span></a></p>',
);
check(
  "链接内多图 + 文本（logo 链接）不误拆",
  !logoMd.includes(")\n\n") && logoMd.includes("explainx.ai"),
  JSON.stringify(logoMd),
);

const scriptStyleMd = htmlToMarkdown(
  "<p>a</p><script>alert(1)</script><style>.x{color:red}</style><noscript>fallback</noscript><template><span>tpl</span></template><p>b</p>",
);
check(
  "script/style/noscript/template 被显式移除，文本不漏进正文",
  scriptStyleMd === "a\n\nb" &&
    !scriptStyleMd.includes("alert") &&
    !scriptStyleMd.includes("color:red") &&
    !scriptStyleMd.includes("fallback") &&
    !scriptStyleMd.includes("tpl"),
  JSON.stringify(scriptStyleMd),
);

check(
  "代码块：默认 code.language-ts 保留语言",
  htmlToMarkdown('<pre><code class="language-ts">const a = 1;</code></pre>') ===
    "```ts\nconst a = 1;\n```",
);
check(
  "代码块：lang-* 边界也保留语言",
  htmlToMarkdown('<pre><code class="lang-js">let b = 2;</code></pre>') ===
    "```js\nlet b = 2;\n```",
);
check(
  "代码块：class 挂在 pre 上也能取到语言",
  htmlToMarkdown('<pre class="language-py"><code>print(1)</code></pre>') ===
    "```py\nprint(1)\n```",
);
check(
  "代码块：无语言 class 时输出不变",
  htmlToMarkdown("<pre><code>plain</code></pre>") === "```\nplain\n```",
);

/* ── 3.5 提取加固：流式隐藏壳 / 质量闸门回退 / 相对 URL 绝对化 ── */

const shellDoc = parseHTML(
  `<html><body><div hidden id="S:1"><p>正文</p></div><div hidden id="S:2"><p>弹窗</p></div><script>$RC("B:1","S:1")</script></body></html>`,
).document as unknown as Document;
unhideStreamedContent(shellDoc);
check(
  "隐藏壳放行：只放行 $RC 点名的 S:N 壳，其余 hidden 不动",
  !shellDoc.getElementById("S:1")?.hasAttribute("hidden") &&
    shellDoc.getElementById("S:2")?.hasAttribute("hidden") === true,
);

const STREAMED_HTML = `<!doctype html><html><head><title>流式渲染的文章 | 测试站</title></head><body>
<nav>导航</nav>
<div hidden id="S:1"><main><article>
<h1>流式渲染的文章</h1>
<p>这是被 Next.js 流式渲染藏在 hidden 壳里的第一段正文，服务端 HTML 里内容完整存在，只是等浏览器里的脚本把隐藏属性移掉之后才显示出来。</p>
<p>第二段用来保证正文字数稳定超过提取门槛，同时让原文基线足够长，质量闸门才能判断 Readability 有没有选对节点而不是抓到页脚。</p>
</article></main></div>
<script>$RC("B:1","S:1")</script>
<footer><p>测试站</p><p>这是一段故意写得足够长的站点介绍，长度超过五十个字符，用来复现 Readability 在正文被隐藏时把页脚当成文章的错误行为。</p></footer>
</body></html>`;
const streamed = extractArticle(STREAMED_HTML, "https://example.com/blog/post");
check(
  "流式隐藏壳：$RC 点名的 S:N 壳被放行，拿到正文而不是页脚",
  streamed?.strategy === "readability" &&
    streamed.markdown.includes("第一段正文") &&
    !streamed.markdown.includes("站点介绍"),
  JSON.stringify({ strategy: streamed?.strategy, head: streamed?.markdown.slice(0, 80) }),
);

const HIDDEN_NO_RC_HTML = `<!doctype html><html><head><title>非流式隐藏</title></head><body>
<div id="app"><p>${"可见噪声文本，用来让 Readability 抓到一段很短的内容，".repeat(3)}</p></div>
<div hidden id="S:9"><article><p>${"回退正文段落：这段文字藏在没有 $RC 标记的隐藏容器里，Readability 会把它当不可见整块删掉，只能靠 article 直接提取兜底。".repeat(10)}</p></article></div>
</body></html>`;
const hiddenNoRc = extractArticle(HIDDEN_NO_RC_HTML, "https://example.com/post");
check(
  "质量闸门回退：Readability 选错且原文显著更长 → 直接转 <article>",
  hiddenNoRc?.strategy === "article" &&
    hiddenNoRc.markdown.includes("回退正文段落") &&
    !hiddenNoRc.markdown.includes("可见噪声"),
  JSON.stringify({ strategy: hiddenNoRc?.strategy, head: hiddenNoRc?.markdown.slice(0, 80) }),
);

const JSONLD_HTML = `<!doctype html><html><head><title>结构化文章</title>
<script type="application/ld+json">${JSON.stringify({
  "@context": "https://schema.org",
  "@type": "Article",
  headline: "结构化文章标题",
  articleBody:
    "第一段结构化正文，来自 JSON-LD 的 articleBody 字段，页面可见区域只渲染了一小段简介，不足以通过正文门槛。\n\n第二段结构化正文，验证回退链能把它拆成 markdown 段落而不是拍成一整行。",
})}</script></head>
<body><div id="root"><p>页面只渲染了一小段简介。</p></div></body></html>`;
const fromJsonLd = extractArticle(JSONLD_HTML, "https://example.com/ld");
check(
  "质量闸门回退：无 <article>/<main> 时取 JSON-LD articleBody",
  fromJsonLd?.strategy === "jsonld" &&
    fromJsonLd.title === "结构化文章标题" &&
    fromJsonLd.markdown.includes("第一段结构化正文") &&
    fromJsonLd.markdown.includes("\n\n第二段结构化正文"),
  JSON.stringify({ strategy: fromJsonLd?.strategy, title: fromJsonLd?.title }),
);

const RELATIVE_URL_HTML = `<!doctype html><html><head><title>相对链接</title></head><body><article>
<p>正文段落足够长，用来验证相对地址是否会被转换成绝对地址，避免剪藏之后的图片和链接全部失效，这里再补一些字数确保超过提取门槛。</p>
<p><a href="/blog/next-post">下一篇文章</a> 与 <a href="https://external.example/x">外链</a></p>
<p><img src="/images/inline.webp" alt="行内图"></p>
<p><img data-src="/images/lazy.webp" alt="懒加载图"></p>
<p><img srcset="/images/small.webp 640w, /images/large.webp 1280w" alt="只有srcset"></p>
</article></body></html>`;
const relative = extractArticle(RELATIVE_URL_HTML, "https://example.com/blog/post");
const relativeMd = relative?.markdown ?? "";
check(
  "相对 URL 绝对化：站内链接与图片地址补齐原文域名",
  relativeMd.includes("https://example.com/blog/next-post") &&
    relativeMd.includes("https://example.com/images/inline.webp") &&
    relativeMd.includes("https://external.example/x") &&
    !relativeMd.includes("](/"),
  JSON.stringify({ strategy: relative?.strategy, md: relativeMd.slice(0, 300) }),
);
check(
  "相对 URL 绝对化：懒加载 data-src 与只有 srcset 的图也能落成绝对地址",
  relativeMd.includes("https://example.com/images/lazy.webp") &&
    relativeMd.includes("https://example.com/images/large.webp"),
  JSON.stringify({ hasLazy: relativeMd.includes("lazy.webp"), hasLarge: relativeMd.includes("large.webp") }),
);

/* ── 4. 落库管线静态扫描 ───────────────────────────────────── */

const clipSrc = readFileSync("src/lib/wiki/clip.ts", "utf8");
const safeFetchSrc = readFileSync("src/lib/wiki/safe-fetch.ts", "utf8");
check("剪藏产物是 Inbox 草稿（防退化的闸）", clipSrc.includes("inbox: true"));
check("provenance 四件套齐全", ["sourceType: \"clip\"", "sourceUrl:", "externalId,", "fetchedAt:"].every((s) => clipSrc.includes(s)));
check("复用 import 同款落库管线（规则不抄两份）", ["docWriteData", "snapshotDocument", "scheduleSemantics", "syncDocumentLinks"].every((s) => clipSrc.includes(s)));
check(
  "幂等：先查既有再抓取 + P2002 兜底回查",
  clipSrc.includes("externalId") &&
    clipSrc.includes("P2002") &&
    clipSrc.indexOf("prisma.document.findFirst") < clipSrc.indexOf("await safeFetchBytes"),
);
check(
  "无旁路写入：只有 create，没有 update/upsert",
  clipSrc.includes("tx.document.create") &&
    !clipSrc.includes(".update(") &&
    !clipSrc.includes(".upsert("),
);
check(
  "重定向每跳过守卫（防 302 进内网，共用 safeFetch）",
  clipSrc.includes("safeFetchBytes") &&
    safeFetchSrc.includes("redirect: \"manual\"") &&
    safeFetchSrc.includes("assertPublicUrl(current)"),
);
check("失败路径全部留痕（wiki.clip 事件）", clipSrc.includes("logEvent(\"wiki.clip\"") && clipSrc.includes("reason: failure.error"));
check(
  "失败事件补结构性字段（httpStatus / errorCode）",
  clipSrc.includes("httpStatus: failure.httpStatus") && clipSrc.includes("errorCode: failure.errorCode"),
);
check("ok 事件带提取策略（回退链哪一档在兜底看得见）", clipSrc.includes("strategy: source.strategy"));
check("出处进正文首行（导出/分享自动带署名）", clipSrc.includes("> 外部剪藏 · [原文]"));
check(
  "出处行与标题截断收进共享 helper（与 inbox HTML 投递同一份，标题上限 60）",
  clipSrc.includes("withClipProvenance(finalUrl, markdown, undefined, source.embeddedCount)") &&
    clipSrc.includes("clipTitle(source.title)") &&
    clipSrc.includes("TITLE_MAX_CHARS"),
);
check(
  "交互图降级提示：出处行后补一行原文链接说明，0/非法值不输出，clamp 99",
  withClipProvenance("https://a.com/post", "# 正文", "2026-12-22", 3) ===
    "> 外部剪藏 · [原文](https://a.com/post) · 2026-12-22\n> 原文含 3 个交互图或动画，Markdown 无法保留，请[查看原文](https://a.com/post)\n\n# 正文" &&
    withClipProvenance("https://a.com/post", "x", "2026-12-22", 150).includes("原文含 99 个") &&
    !withClipProvenance("https://a.com/post", "x", "2026-12-22", -1).includes("原文含") &&
    !withClipProvenance("https://a.com/post", "x", "2026-12-22", Number.NaN).includes("原文含"),
);
const embeddedHtml = `<html><body><article><h1>交互页</h1><p>${"这是一段足够长的正文内容，用来通过提取质量闸门。".repeat(30)}</p><iframe src="https://example.com/embed"></iframe><canvas></canvas><p>${"后续正文内容继续补齐长度。".repeat(30)}</p></article></body></html>`;
const embeddedSource = extractArticleSource(embeddedHtml, "https://example.com/a");
check(
  "交互节点计数：Readability 处理前在主容器内统计 iframe/canvas/object/embed",
  embeddedSource !== null && embeddedSource.embeddedCount === 2,
  JSON.stringify(embeddedSource && { strategy: embeddedSource.strategy, embeddedCount: embeddedSource.embeddedCount }),
);
check(
  "阈值分层：抓取页字节上限与正文 512K 上限分离（不再用 IMPORT_FILE_MAX 判整页）",
  clipSrc.includes("CLIP_HTML_MAX_BYTES") &&
    clipSrc.includes("CONTENT_MAX_CHARS") &&
    safeFetchSrc.includes("readBoundedHtmlBytes") &&
    clipSrc.includes("decodeHtmlBytes") &&
    !clipSrc.includes("IMPORT_FILE_MAX"),
);
const limitsSrc = readFileSync("src/lib/limits.ts", "utf8");
check(
  "新上限登记在唯一来源 limits.ts",
  ["CLIP_HTML_MAX_BYTES", "INBOX_HTML_MAX_CHARS", "CONTENT_MAX_CHARS"].every((key) =>
    limitsSrc.includes(key),
  ),
);

const obsSrc = readFileSync("src/lib/observability.ts", "utf8");
check("wiki.clip 已登记且失败为 warn", obsSrc.includes("| \"wiki.clip\"") && obsSrc.includes("case \"wiki.clip\":"));

/* ── 5. 接线 ───────────────────────────────────────────────── */

const routeSrc = readFileSync("src/app/api/wiki/clip/route.ts", "utf8");
check("路由鉴权与 import 同口径", routeSrc.includes("requireUser"));
check(
  "十种失败都有可读报错（失败口径与分档映射收敛到 clip.ts）",
  [
    "invalid_url",
    "private_address",
    "fetch_http",
    "fetch_timeout",
    "fetch_network",
    "page_too_large",
    "content_too_large",
    "not_html",
    "extract_failed",
    "save_failed",
  ].every((k) => clipSrc.includes(k)) &&
    routeSrc.includes("clipFailureResponse") &&
    !clipSrc.includes("fetch_failed") &&
    !clipSrc.includes("too_large: { message"),
);
check("幂等命中返回 200，新建 201", routeSrc.includes("duplicated ? 200 : 201"));

const docsPageSrc = readFileSync("src/app/docs/all/page.tsx", "utf8");
check("/docs/all 工具条挂了剪藏入口", docsPageSrc.includes("WikiClipButton"));
const clipUiSrc = readFileSync("src/components/wiki/WikiClip.tsx", "utf8");
check("剪藏弹窗说清草稿语义 + 成功直达文档", clipUiSrc.includes("收件箱草稿") && clipUiSrc.includes("router.push(`/docs/"));
check("列表行有出处徽标", readFileSync("src/components/docs/DocList.tsx", "utf8").includes("doc.sourceType"));
const docDetailSrc = readFileSync("src/app/docs/[id]/page.tsx", "utf8");
const docMetaSrc = readFileSync("src/components/docs/DocMetaCard.tsx", "utf8");
check(
  "阅读页有原文链接（外部内容对接收者同样标注）",
  docDetailSrc.includes("doc.sourceType && doc.sourceUrl"),
);
check(
  "原文链接用域名做文案、新窗口打开，只放行 http/https",
  docDetailSrc.includes("parsed.hostname") &&
    docDetailSrc.includes("打开原文：") &&
    docDetailSrc.includes('parsed.protocol !== "http:"') &&
    docMetaSrc.includes('target="_blank"') &&
    docMetaSrc.includes("打开原文"),
);

/* ── 6. 数据模型 ───────────────────────────────────────────── */

const schemaSrc = readFileSync("prisma/schema.prisma", "utf8");
check("Document 有 provenance 四列与用户内唯一约束", ["sourceType  String?", "sourceUrl   String?", "externalId  String?", "fetchedAt   DateTime?", "@@unique([ownerId, externalId])"].every((s) => schemaSrc.includes(s)));
const mapperSrc = readFileSync("src/lib/db-mappers.ts", "utf8");
check("docWriteData 带 provenance（写入点一起落）", mapperSrc.includes("sourceType: doc.sourceType ?? null") && mapperSrc.includes("fetchedAt: doc.fetchedAt ? new Date(doc.fetchedAt) : null"));