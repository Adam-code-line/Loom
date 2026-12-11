import { jsonError, readJson, route } from "@/lib/api";
import {
  INGEST_IDEMPOTENCY_KEY_MAX,
  INGEST_SOURCE_URL_MAX,
  INGEST_TITLE_MAX,
  IngestError,
  ingestInboxContent,
  type IngestInput,
} from "@/lib/inbox/ingest";
import { requireMcpToken, requireWriteRateLimit } from "@/lib/mcp/auth";

/**
 * POST /api/external/inbox —— 通用正文投递（docs/05-对话与Agent/外部内容投递入口方案.md §4.1-A）。
 *
 * 任何脚本、浏览器扩展、系统快捷指令都能把一段 Markdown/纯文本存进 Inbox：
 * 身份只来自 Bearer 令牌（需 inbox-write），正文一律进草稿，
 * 幂等与落库细节由 `lib/inbox/ingest.ts` 统一处理。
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

  const input: IngestInput = {
    content,
    title: typeof body.title === "string" ? body.title.slice(0, INGEST_TITLE_MAX) : undefined,
    sourceUrl: typeof body.sourceUrl === "string" ? body.sourceUrl : undefined,
    sourceType: "api",
    idempotencyKey:
      typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
    tags: Array.isArray(body.tags) ? body.tags : [],
    channel,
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
