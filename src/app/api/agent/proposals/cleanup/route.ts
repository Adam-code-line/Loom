import { route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { cleanupAgentProposals } from "@/lib/agent/cleanup";

/**
 * /api/agent/proposals/cleanup
 *
 * 手动清理自己的失效提案（B2）：删掉全部 stale / superseded。
 * 自动巡检（worker）另有 30 天保留期；这里是"我现在就想清干净"的出口。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const result = await cleanupAgentProposals(Date.now(), {
    ownerId: user.id,
    deleteAllStale: true,
  });
  return Response.json(result);
});
