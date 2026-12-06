import { route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { dedupeBriefArtifacts } from "@/lib/agent/cleanup";

/**
 * POST /api/agent/tasks/dedup
 *
 * 清理历史重复的今日上下文（B5）：在飞的简报 / 体检任务只留一条，
 * 同一天的待签收简报提案只留最新一份。只收敛、不删除，用户可从今天页
 * 的提示条主动触发。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const result = await dedupeBriefArtifacts(user.id);
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
});
