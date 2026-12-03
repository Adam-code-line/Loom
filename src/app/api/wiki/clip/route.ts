import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { clipWebPage, type ClipFailure } from "@/lib/wiki/clip";

/**
 * POST /api/wiki/clip —— 网页剪藏（docs/外部上下文源方案.md P0）。
 *
 * 收一个 URL，服务端抓取 → 正文提取 → Inbox 草稿（带出处）。
 * 幂等：同 URL 重复剪藏返回既有文档（duplicated=true，200），不产生副本。
 * 失败原因逐一映射成可读报错——提取失败不落空壳草稿。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FAILURE_MESSAGES: Record<ClipFailure, { message: string; status: number }> = {
  invalid_url: { message: "URL 不合法：只支持 http/https 的完整链接", status: 422 },
  private_address: { message: "拒绝抓取内网/本机地址", status: 403 },
  fetch_failed: { message: "抓取失败：网络错误、超时或对方拒绝访问", status: 502 },
  too_large: { message: "页面过大（超过 512K 字符），请手动摘录", status: 413 },
  not_html: { message: "该链接不是 HTML 页面（可能是文件下载或接口）", status: 422 },
  extract_failed: { message: "无法提取正文（可能是动态渲染或需要登录的页面）", status: 422 },
};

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
    const { message, status } = FAILURE_MESSAGES[out.error];
    return jsonError(message, status);
  }
  return Response.json(out.result, { status: out.result.duplicated ? 200 : 201 });
});