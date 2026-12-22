/**
 * 外部内容投递入口 D0 的守卫（docs/05-对话与Agent/外部内容投递入口方案.md §四 / §九 / §十）。
 *
 *   npx vitest run verify/external-inbox.test.ts
 *
 * 锁四件事：
 *   1. 共享内核的纯函数：幂等键与剪藏同键、标签/标题归一、错误码；
 *   2. 内核不变量：只建 Inbox 草稿、复用快照与双链、审计 external.ingest、无旁路写；
 *   3. 两个端点：Bearer inbox-write、写限流、413/422 映射、未走会话鉴权；
 *   4. MCP 写工具已改调内核，不再有第二套建稿实现。
 */
import { readFileSync } from "node:fs";

import { check } from "./_harness";
import {
  INGEST_TAG_COUNT_MAX,
  INGEST_TITLE_MAX,
  IngestError,
  ingestExternalId,
  normalizeIngestTags,
  titleFromContent,
} from "../src/lib/inbox/ingest";
import { CONTENT_MAX_CHARS, INBOX_HTML_MAX_CHARS, TITLE_MAX_CHARS } from "../src/lib/limits";
import {
  clipExternalId,
  clipProvenanceLine,
  clipTitle,
  normalizeClipUrl,
  withClipProvenance,
} from "../src/lib/wiki/clip";

/* ── 1. 幂等键 ─────────────────────────────────────────────── */

const normalized = normalizeClipUrl("https://a.com/post/")!;
check(
  "有 URL：与剪藏共用同一幂等键（同 URL 两入口只生成一份）",
  ingestExternalId({ sourceUrl: "https://a.com/post/#x" }) === clipExternalId(normalized),
);
check(
  "有 URL：写法差异（尾斜杠 / fragment / host 大小写）归一后同键",
  ingestExternalId({ sourceUrl: "https://A.com/post/" }) ===
    ingestExternalId({ sourceUrl: "https://a.com/post#frag" }),
);
check(
  "显式 idempotencyKey 优先于 sourceUrl（选中文字不占用整页键）",
  ingestExternalId({ sourceUrl: "https://a.com/post", idempotencyKey: "selection:abc" }) ===
    ingestExternalId({ sourceUrl: "https://a.com/post", idempotencyKey: "selection:abc" }) &&
    ingestExternalId({ sourceUrl: "https://a.com/post", idempotencyKey: "selection:abc" }) !==
      ingestExternalId({ sourceUrl: "https://a.com/post" }),
);
check(
  "无 URL：idempotencyKey 稳定且不等于原文",
  ingestExternalId({ idempotencyKey: "abc" }) ===
    ingestExternalId({ idempotencyKey: " abc " }) &&
    ingestExternalId({ idempotencyKey: "abc" }) !== "abc",
);
check(
  "不同 idempotencyKey 不同键",
  ingestExternalId({ idempotencyKey: "abc" }) !== ingestExternalId({ idempotencyKey: "abd" }),
);
check(
  "显式 externalId 优先（邮件 Message-ID 场景）",
  ingestExternalId({ externalId: "email:abc", sourceUrl: "https://a.com/post" }) === "email:abc",
);
check("无任何幂等输入时返回 undefined", ingestExternalId({}) === undefined);
check(
  "非 http(s) URL 不参与 URL 幂等（无 key 时即不承诺幂等）",
  ingestExternalId({ sourceUrl: "javascript:alert(1)" }) === undefined,
);

/* ── 2. 归一与错误码 ───────────────────────────────────────── */

check(
  "标签：去空白 / 小写 / 去空 / 去重 / 丢弃非字符串",
  JSON.stringify(normalizeIngestTags([" A ", "a", "B", "", 3])) === JSON.stringify(["a", "b"]),
);
check(
  `标签上限 ${INGEST_TAG_COUNT_MAX}`,
  normalizeIngestTags(Array.from({ length: 20 }, (_, i) => `t${i}`)).length ===
    INGEST_TAG_COUNT_MAX,
);
check("标签：非数组输入返回空数组", normalizeIngestTags("a,b").length === 0);

check("标题：取正文第一个非空行并去 Markdown 前缀", titleFromContent("# 织机\n正文") === "织机");
check("标题：列表项前缀也去掉", titleFromContent("- 第一条\n- 第二条") === "第一条");
check("标题：无内容时回退", titleFromContent("   \n \t ", "回退") === "回退");

const ingestErr = new IngestError("too_large", "太大");
check(
  "IngestError 携带 failure 码（端点据此映射 413）",
  ingestErr instanceof Error && ingestErr.failure === "too_large",
);

/* ── 2.5 标题上限与出处行（方案 B 共享 helper） ─────────────── */

check(
  "标题上限统一为 60（剪藏 / 通用投递 / 正文首行回退同口径）",
  TITLE_MAX_CHARS === 60 && INGEST_TITLE_MAX === TITLE_MAX_CHARS,
);
check(
  "clipTitle 去空白并截断到统一上限",
  clipTitle(`  ${"长".repeat(80)}  `).length === TITLE_MAX_CHARS,
);
check("titleFromContent 回退标题同上限", titleFromContent("长".repeat(80)).length === TITLE_MAX_CHARS);
check(
  "出处行：剪藏与 HTML 投递共用同一格式",
  clipProvenanceLine("https://a.com/post", "2026-12-22") ===
    "> 外部剪藏 · [原文](https://a.com/post) · 2026-12-22",
);
check(
  "出处行 + 正文：空行分隔",
  withClipProvenance("https://a.com/post", "# 标题正文", "2026-12-22") ===
    "> 外部剪藏 · [原文](https://a.com/post) · 2026-12-22\n\n# 标题正文",
);

/* ── 3. 内核不变量（静态扫描） ─────────────────────────────── */

const ingestSrc = readFileSync("src/lib/inbox/ingest.ts", "utf8");
check("内核写死 inbox: true（签收闸）", ingestSrc.includes("inbox: true"));
check(
  "复用既有落库管线（快照 + 双链）",
  ingestSrc.includes("snapshotDocument") && ingestSrc.includes("syncDocumentLinks"),
);
check(
  "幂等键统一到 clipExternalId",
  ingestSrc.includes("clipExternalId") && ingestSrc.includes("normalizeClipUrl"),
);
check(
  "只新建，不更新 / 不删除 / 不转正（文档与附件同事务建行）",
  ingestSrc.includes("tx.document.create") &&
    ingestSrc.includes("$transaction") &&
    !ingestSrc.includes(".update(") &&
    !ingestSrc.includes(".upsert(") &&
    !ingestSrc.includes(".delete("),
);
check("并发撞唯一约束回查（P2002）", ingestSrc.includes("P2002"));
check(
  "审计 external.ingest：ok / duplicate / error 三条路径都在",
  (ingestSrc.match(/"external.ingest"/g) ?? []).length >= 3,
);
check(
  "审计不落正文（只记 chars / docId / reason）",
  ingestSrc.includes("chars: content.length") &&
    !/logEvent\("external\.ingest"[\s\S]{0,200}?content:/.test(ingestSrc),
);
check(
  "最终正文超限不再静默：抛错前打 external.ingest { reason: markdown_too_large }",
  ingestSrc.includes('reason: "markdown_too_large"') &&
    ingestSrc.indexOf('reason: "markdown_too_large"') < ingestSrc.indexOf('new IngestError("too_large"'),
);

/* ── 4. REST 端点与限流 ───────────────────────────────────── */

const inboxRoute = readFileSync("src/app/api/external/inbox/route.ts", "utf8");
const clipRoute = readFileSync("src/app/api/external/clip/route.ts", "utf8");

check(
  "正文投递：Bearer inbox-write + 写限流",
  inboxRoute.includes('requireMcpToken(req, "inbox-write")') &&
    inboxRoute.includes("requireWriteRateLimit"),
);
check(
  "正文投递：幂等命中 200 / 新建 201 / 超限 413",
  inboxRoute.includes("duplicated ? 200 : 201") && inboxRoute.includes('"too_large" ? 413 : 422'),
);
check("正文投递：不依赖浏览器会话（身份只来自令牌）", !inboxRoute.includes("requireUser"));
check(
  "正文投递：contentFormat 可选，缺省 markdown（向后兼容）",
  inboxRoute.includes('const contentFormat = body.contentFormat === "html" ? "html" : "markdown"') &&
    inboxRoute.includes('contentFormat 只支持 "markdown" 或 "html"'),
);
check(
  "正文投递：contentFormat=html → 输入 HTML 2M 上限 + 唯一 htmlToMarkdown + 共享出处行",
  inboxRoute.includes("INBOX_HTML_MAX_CHARS") &&
    inboxRoute.includes("htmlToMarkdown") &&
    inboxRoute.includes("withClipProvenance(") &&
    inboxRoute.includes("clipTitle(") &&
    INBOX_HTML_MAX_CHARS === 2 * 1024 * 1024 &&
    CONTENT_MAX_CHARS === 512 * 1024,
);
check(
  "正文投递：HTML 必须有 http/https sourceUrl（整页幂等键与出处行）",
  inboxRoute.includes('contentFormat=html 需要 http/https 的 sourceUrl') &&
    inboxRoute.includes("normalizeClipUrl(sourceUrl)"),
);
check(
  "正文投递：sourceType 由服务端按 contentFormat 推导，不读客户端自报字段",
  inboxRoute.includes('sourceType = "clip"') && !inboxRoute.includes("body.sourceType"),
);
check(
  "正文投递：HTML 转换空结果 / 输入超限 留观测事件（输入与输出超限原因分开）",
  inboxRoute.includes("html_empty") &&
    inboxRoute.includes("html_input_too_large") &&
    !inboxRoute.includes("html_too_large") &&
    inboxRoute.includes("HTML 中没有可转换的正文"),
);
check(
  "URL 投递：Bearer inbox-write + 写限流 + 复用剪藏",
  clipRoute.includes('requireMcpToken(req, "inbox-write")') &&
    clipRoute.includes("requireWriteRateLimit") &&
    clipRoute.includes("clipWebPage"),
);
check("URL 投递：失败口径与站内剪藏一致（共用同一映射）", clipRoute.includes("clipFailureResponse"));
check(
  "URL 投递：失败事件带 httpStatus / errorCode",
  clipRoute.includes("httpStatus: out.httpStatus") && clipRoute.includes("errorCode: out.errorCode"),
);
check(
  "URL 投递：审计覆盖成功与失败",
  clipRoute.includes('source: "clip"') && clipRoute.includes('outcome: "error"'),
);

const authSrc = readFileSync("src/lib/mcp/auth.ts", "utf8");
check(
  "写限流按方案：60/分钟 + 600/小时（令牌）、240/分钟（IP）",
  authSrc.includes("mcp:write:min:") &&
    authSrc.includes("60, 60_000") &&
    authSrc.includes("mcp:write:hour:") &&
    authSrc.includes("600, 3_600_000") &&
    authSrc.includes("240, 60_000"),
);

const middlewareSrc = readFileSync("src/middleware.ts", "utf8");
check(
  "Bearer 端点豁免中间件同源校验（扩展 Origin 是 chrome-extension://）",
  middlewareSrc.includes('"/api/external/"') &&
    middlewareSrc.includes('"/api/mcp"') &&
    middlewareSrc.includes("isTokenApi(pathname)"),
);

const obsSrc = readFileSync("src/lib/observability.ts", "utf8");
check(
  "external.ingest 已登记：ok=info / duplicate=debug / error=error",
  obsSrc.includes('| "external.ingest"') &&
    obsSrc.includes('case "external.ingest":') &&
    obsSrc.includes('outcome === "error" ? "error"'),
);

/* ── 5. MCP 写工具改调内核 ────────────────────────────────── */

const writeSrc = readFileSync("src/lib/mcp/write-tools.ts", "utf8");
check("save_to_inbox 调共享内核", writeSrc.includes("ingestInboxContent"));
check("MCP 层不再直接建稿（无 prisma 写调用）", !writeSrc.includes("prisma.document.create"));
check("MCP 层不再算独立幂等键（无 mcp: 前缀）", !writeSrc.includes("`mcp:"));

/* ── 6. 移动端与设置页说明（D2） ───────────────────────────── */

const deliveryPanel = readFileSync("src/components/settings/DeliveryPanel.tsx", "utf8");
check(
  "设置页挂出投递方式区块",
  readFileSync("src/app/settings/tokens/page.tsx", "utf8").includes("<DeliveryPanel />"),
);
check(
  "区块覆盖两个端点与浏览器扩展",
  deliveryPanel.includes("/api/external/inbox") &&
    deliveryPanel.includes("/api/external/clip") &&
    deliveryPanel.includes("extension/dist"),
);
check(
  "示例域名取当前 origin（复制即可用）",
  deliveryPanel.includes("window.location.origin"),
);
check(
  "移动端说明含 iOS 与 Android 两种快捷指令",
  deliveryPanel.includes("iOS 快捷指令") && deliveryPanel.includes("HTTP Shortcuts"),
);

const mobileDoc = readFileSync("docs/05-对话与Agent/移动端投递快捷指令.md", "utf8");
check(
  "文档写清两端点、请求头、分享菜单与错误码",
  ["/api/external/clip", "/api/external/inbox", "Authorization", "共享表单", "401", "403", "429"].every(
    (key) => mobileDoc.includes(key),
  ),
);
