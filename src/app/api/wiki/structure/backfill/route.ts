import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import {
  applyWikiBackfillPlan,
  loadOwnerBackfillPlan,
} from "@/lib/wiki/index-tree-backfill-io";

/**
 * POST /api/wiki/structure/backfill —— 首次回填 dry-run / 落库
 * （索引树可视化维护与自动归位方案 §6.1）。
 *
 * body：`{ apply?: boolean }`
 *   - 默认 dry-run：只返回计划（容器、放置、跳过原因），不写库；
 *   - `apply: true` 才落库，规则与 `scripts/wiki-index-backfill.ts --apply` 完全一致。
 *
 * 只登记 / 复用同名索引与已放置主题，不修改正文、标签、sourceDocIds 与目录。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as { apply?: unknown } | null;
  const apply = body?.apply === true;

  const plan = await loadOwnerBackfillPlan(user.id);
  if (!apply) {
    return Response.json({ applied: false, plan });
  }
  const result = await applyWikiBackfillPlan(plan);
  return Response.json({ applied: true, plan, result });
});
