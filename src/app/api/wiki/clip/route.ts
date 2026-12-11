import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { CLIP_FAILURE_MESSAGES, clipWebPage } from "@/lib/wiki/clip";

/**
 * POST /api/wiki/clip —— 网页剪藏（docs/05-对话与Agent/外部上下文源方案.md P0）。
 *
 * 收一个 URL，服务端抓取 → 正文提取 → Inbox 草稿（带出处）。
 * 幂等：同 URL 重复剪藏返回既有文档（duplicated=true，200），不产生副本。
 * 失败原因逐一映射成可读报错——提取失败不落空壳草稿。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as { url?: unknown } | null;
  if (!body || typeof body.url !== "string" || !body.url.trim()) {
    return jsonError("缺少 url 字段");
  }
  if (body.url.length > 2048) {
    return jsonError("URL 过长", 422);
  }

  const out = await clipWebPage(body.url, { ownerId: user.id });
  if ("error" in out) {
    const { message, status } = CLIP_FAILURE_MESSAGES[out.error];
    return jsonError(message, status);
  }
  return Response.json(out.result, { status: out.result.duplicated ? 200 : 201 });
});