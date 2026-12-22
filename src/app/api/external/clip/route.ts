import { jsonError, readJson, route } from "@/lib/api";
import { requireMcpToken, requireWriteRateLimit } from "@/lib/mcp/auth";
import { logEvent } from "@/lib/observability";
import { clipFailureResponse, clipWebPage } from "@/lib/wiki/clip";

/**
 * POST /api/external/clip —— 通用 URL 投递（docs/05-对话与Agent/外部内容投递入口方案.md §4.1-B）。
 *
 * 只发 URL，正文由服务端抓取（复用剪藏的 SSRF 守卫 / readability / URL 幂等）。
 * 与 `/api/external/inbox` 拆开的理由：URL 投递会触发抓取与提取，
 * 失败语义与"正文投递"完全不同，不该挤进同一个端点。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const principal = await requireMcpToken(req, "inbox-write");
  requireWriteRateLimit(req, principal);

  const body = (await readJson(req)) as { url?: unknown } | null;
  if (!body || typeof body.url !== "string" || !body.url.trim()) {
    return jsonError("缺少 url 字段", 422);
  }
  if (body.url.length > 2048) {
    return jsonError("URL 过长", 422);
  }

  const out = await clipWebPage(body.url, { ownerId: principal.userId });
  if ("error" in out) {
    const { message, status } = clipFailureResponse(out);
    logEvent("external.ingest", {
      source: "clip",
      outcome: "error",
      reason: out.error,
      ...(out.httpStatus !== undefined ? { httpStatus: out.httpStatus } : {}),
      ...(out.errorCode !== undefined ? { errorCode: out.errorCode } : {}),
    });
    return jsonError(message, status);
  }

  logEvent("external.ingest", {
    source: "clip",
    outcome: out.result.duplicated ? "duplicate" : "ok",
    docId: out.result.docId,
  });
  return Response.json(out.result, { status: out.result.duplicated ? 200 : 201 });
});
