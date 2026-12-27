import { jsonError, route } from "@/lib/api";
import { loadVisibility } from "@/lib/documents/access";
import { GALLERY_PAGE_DEFAULT, loadGalleryPage } from "@/lib/media/gallery";
import { parseThumbWidth } from "@/lib/media/gallery-shared";
import { requireUser } from "@/lib/session";

/**
 * GET /api/gallery —— 图片画廊列表（对话右栏「图片」Tab 与未来的接入方共用）。
 *
 * 参数（全部可选）：
 *   q      检索词（先命中文档再与附件求交，不新造图片索引）
 *   inbox  `formal` = 仅正式文档；缺省含草稿（剪藏先入草稿，方案 §5.4）
 *   source `clip` / `upload`
 *   cursor `(createdAt,id)` 游标（上一页返回的 nextCursor）
 *   take   每页条数（读模型内部 clamp）
 *   sort   `recent`（默认）/ `oldest`
 *   w      缩略图档位 320 / 480
 *
 * 权限一律在服务端读模型里收口（P0 只看自己的文档，与「我的文档」一致）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const url = new URL(req.url);

  const q = (url.searchParams.get("q") ?? "").trim();
  const source = url.searchParams.get("source");
  if (source && source !== "clip" && source !== "upload") {
    return jsonError("source 只支持 clip / upload", 422);
  }
  // 深链只看某篇文档；文档可见性在读模型里再判一次（不可见 = 0 张，不漏）。
  const doc = (url.searchParams.get("doc") ?? "").trim();
  // 主题卡封面 / 徽标：只看某主题页的来源文档附图。
  const topic = (url.searchParams.get("topic") ?? "").trim();
  const includeShared = url.searchParams.get("shared") === "1";
  const captionMissing = url.searchParams.get("caption") === "missing";
  const takeRaw = Number.parseInt(url.searchParams.get("take") ?? "", 10);
  const thumbWidth = parseThumbWidth(url.searchParams.get("w"));

  const viewer = await loadVisibility(user.id);
  const page = await loadGalleryPage(
    {
      viewer,
      // 默认含草稿：剪藏文档默认 inbox，排除草稿会让画廊当场空掉。
      includeDrafts: url.searchParams.get("inbox") !== "formal",
      includeShared,
      captionMissing,
      ...(doc ? { docId: doc } : {}),
      ...(topic ? { topicId: topic } : {}),
      ...(q ? { q } : {}),
      ...(source ? { source: source as "clip" | "upload" } : {}),
    },
    {
      cursor: url.searchParams.get("cursor"),
      take: Number.isFinite(takeRaw) ? takeRaw : GALLERY_PAGE_DEFAULT,
      sort: url.searchParams.get("sort") === "oldest" ? "oldest" : "recent",
      ...(thumbWidth ? { thumbWidth } : {}),
    },
  );

  return Response.json({
    images: page.images,
    total: page.total,
    nextCursor: page.nextCursor,
  });
});
