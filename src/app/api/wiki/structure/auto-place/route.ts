import { route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { autoPlaceUnplacedTopics } from "@/lib/wiki/index-navigation";

/**
 * POST /api/wiki/structure/auto-place —— 整理未归入主题
 * （索引树可视化维护与自动归位方案 §4.1 / §4.3）。
 *
 * 只把未放置主题放进**已有**索引；没有唯一匹配就留在未归入，绝不新建索引。
 * 与主题签收时的自动归位共用 `autoPlaceUnplacedTopics`，不另写判定。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const result = await autoPlaceUnplacedTopics({
    ownerId: user.id,
    actorId: user.id,
  });
  return Response.json(result);
});
