import { buildContextPack } from "@/lib/chat/context-pack";
import { jsonError, readJson, route } from "@/lib/api";
import { requireMcpRateLimit, requireMcpToken } from "@/lib/mcp/auth";
import { logEvent } from "@/lib/observability";

/**
 * POST /api/external/context —— REST 形态的上下文包（docs/05-对话与Agent/外部使用与集成优化方案.md §3.3.3）。
 *
 * 给接不了 MCP 的系统（机器人后端、webhook、脚本）用；业务逻辑与 get_context
 * 完全同源（buildContextPack），只是换了 HTTP 壳与鉴权方式。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const principal = await requireMcpToken(req, "read");
  requireMcpRateLimit(req, principal);

  const body = (await readJson(req)) as Partial<{ query: unknown; maxChars: unknown }> | null;
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (!query) return jsonError("query 不能为空", 422);

  // 与 MCP 的 maxChars 同界：2000–12000；非法值静默夹紧，不报错。
  const raw = typeof body?.maxChars === "number" && Number.isFinite(body.maxChars)
    ? Math.floor(body.maxChars)
    : undefined;
  const maxChars = raw === undefined ? undefined : Math.min(12_000, Math.max(2_000, raw));

  const pack = await buildContextPack(query, principal.userId, maxChars ? { maxChars } : undefined);
  logEvent("mcp.context", { outcome: pack.text ? "ok" : "empty", chars: pack.chars });

  return Response.json({
    text: pack.text ?? "",
    citations: pack.citations ?? [],
    chars: pack.chars,
    mode: pack.mode ?? "lexical",
    droppedChunks: pack.droppedChunks,
    droppedDocs: pack.droppedDocs,
  });
});
