import { jsonError, readJson, route } from "@/lib/api";
import { discardStagedAttachments, type StagedAttachment } from "@/lib/documents/attachments";
import {
  INGEST_IDEMPOTENCY_KEY_MAX,
  INGEST_SOURCE_URL_MAX,
  INGEST_TITLE_MAX,
  IngestError,
  findExistingIngest,
  ingestInboxContent,
  type IngestInput,
  type IngestSource,
} from "@/lib/inbox/ingest";
import { INBOX_HTML_MAX_CHARS } from "@/lib/limits";
import { requireMcpToken, requireWriteRateLimit } from "@/lib/mcp/auth";
import { logEvent } from "@/lib/observability";
import { clipTitle, normalizeClipUrl, withClipProvenance } from "@/lib/wiki/clip";
import { localizeClipHtmlImages, type ClipImageStats } from "@/lib/wiki/clip-images";
import { htmlToMarkdown } from "@/lib/wiki/markdown";

/**
 * POST /api/external/inbox —— 通用正文投递（docs/05-对话与Agent/外部内容投递入口方案.md §4.1-A）。
 *
 * 任何脚本、浏览器扩展、系统快捷指令都能把一段 Markdown/纯文本存进 Inbox：
 * 身份只来自 Bearer 令牌（需 inbox-write），正文一律进草稿，
 * 幂等与落库细节由 `lib/inbox/ingest.ts` 统一处理。
 *
 * `contentFormat: "html"`（可选，缺省 markdown）给扩展端整页提取用：
 * 先按 INBOX_HTML_MAX_CHARS 校验输入 HTML（独立于最终正文 512K 上限），
 * 幂等预查（重复不下载图片）→ 正文图片本地化（与服务端剪藏共用）→ 唯一实现
 * `htmlToMarkdown`，补与服务端剪藏同格式的出处行；可选 `embeddedCount`
 * （扩展端提取前统计的交互节点数）只用于在出处行后补降级提示，服务端校验并 clamp；
 * `sourceType` 由服务端推导为 `clip`，不读客户端自报字段。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 审计用的细粒度来源：只认这三个，其余按 api 处理。 */
const CHANNELS = new Set(["api", "shortcut", "extension"]);

export const POST = route(async (req: Request): Promise<Response> => {
  const principal = await requireMcpToken(req, "inbox-write");
  requireWriteRateLimit(req, principal);

  const body = (await readJson(req)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonError("请求体必须是 JSON 对象", 400);
  }

  const content = typeof body.content === "string" ? body.content : "";
  if (!content.trim()) return jsonError("content 不能为空", 422);

  if (body.contentFormat !== undefined) {
    if (body.contentFormat !== "markdown" && body.contentFormat !== "html") {
      return jsonError('contentFormat 只支持 "markdown" 或 "html"', 422);
    }
  }
  const contentFormat = body.contentFormat === "html" ? "html" : "markdown";

  if (body.title !== undefined && typeof body.title !== "string") {
    return jsonError("title 必须是字符串", 422);
  }
  if (body.sourceUrl !== undefined) {
    if (typeof body.sourceUrl !== "string" || !body.sourceUrl.trim()) {
      return jsonError("sourceUrl 必须是非空字符串", 422);
    }
    if (body.sourceUrl.length > INGEST_SOURCE_URL_MAX) {
      return jsonError("sourceUrl 过长", 422);
    }
    try {
      new URL(body.sourceUrl);
    } catch {
      return jsonError("sourceUrl 不是合法 URL", 422);
    }
  }
  if (body.idempotencyKey !== undefined) {
    if (typeof body.idempotencyKey !== "string" || !body.idempotencyKey.trim()) {
      return jsonError("idempotencyKey 必须是非空字符串", 422);
    }
    if (body.idempotencyKey.length > INGEST_IDEMPOTENCY_KEY_MAX) {
      return jsonError("idempotencyKey 过长", 422);
    }
  }
  if (body.tags !== undefined && !Array.isArray(body.tags)) {
    return jsonError("tags 必须是字符串数组", 422);
  }

  const channel = typeof body.source === "string" && CHANNELS.has(body.source)
    ? body.source
    : "api";

  let sourceUrl = typeof body.sourceUrl === "string" ? body.sourceUrl : undefined;
  let sourceType: IngestSource = "api";
  let title = typeof body.title === "string" ? body.title.slice(0, INGEST_TITLE_MAX) : undefined;
  let markdown = content;
  let staged: StagedAttachment[] = [];
  let imageStats: ClipImageStats | undefined;
  const idempotencyKey =
    typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined;
  // 扩展端在 Readability 前统计的交互/嵌入节点数（可选字段；服务端校验并 clamp 0–99）。
  const embeddedCount =
    typeof body.embeddedCount === "number" && Number.isFinite(body.embeddedCount)
      ? Math.max(0, Math.min(99, Math.floor(body.embeddedCount)))
      : 0;

  if (contentFormat === "html") {
    const normalized = sourceUrl ? normalizeClipUrl(sourceUrl) : null;
    if (!normalized) {
      return jsonError("contentFormat=html 需要 http/https 的 sourceUrl（参与幂等键与出处行）", 422);
    }
    if (content.length > INBOX_HTML_MAX_CHARS) {
      logEvent("external.ingest", { source: channel, outcome: "error", reason: "html_input_too_large" });
      return jsonError(`HTML 超过 ${INBOX_HTML_MAX_CHARS / 1024 / 1024}M 字符上限`, 413);
    }
    // 幂等预查放在图片本地化之前：同 URL 重复投递不重复下载图片。
    const existing = await findExistingIngest(principal.userId, {
      sourceUrl: normalized,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
    if (existing) {
      logEvent("external.ingest", {
        source: channel,
        outcome: "duplicate",
        docId: existing.docId,
      });
      return Response.json({ ...existing, duplicated: true }, { status: 200 });
    }
    const localized = await localizeClipHtmlImages(content);
    staged = localized.attachments;
    imageStats = localized.stats;
    const converted = htmlToMarkdown(localized.html);
    if (!converted) {
      await discardStagedAttachments(staged);
      logEvent("external.ingest", { source: channel, outcome: "error", reason: "html_empty" });
      return jsonError("HTML 中没有可转换的正文（内容为空或只有脚本样式）", 422);
    }
    markdown = withClipProvenance(normalized, converted, undefined, embeddedCount);
    sourceUrl = normalized;
    sourceType = "clip";
    title = clipTitle(title || new URL(normalized).hostname);
  }

  const input: IngestInput = {
    content: markdown,
    title,
    sourceUrl,
    sourceType,
    idempotencyKey,
    tags: Array.isArray(body.tags) ? body.tags : [],
    channel,
    attachments: staged,
    imageStats,
  };

  try {
    const result = await ingestInboxContent(principal.userId, input);
    return Response.json(result, { status: result.duplicated ? 200 : 201 });
  } catch (e) {
    if (e instanceof IngestError) {
      return jsonError(e.message, e.failure === "too_large" ? 413 : 422);
    }
    throw e;
  }
});
