import { route } from "@/lib/api";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { loadTopicCandidates } from "@/lib/wiki/topic-guard";

/**
 * GET /api/wiki/topics/candidates?exclude=<docId>&q=<关键词>
 *
 * 合并主题页时的候选目标（主题页右上「合并到…」的列表）：
 * 只给**自己的正式主题页**，排除被并页与已合并页；返回来源数供人判断。
 * 判重口径复用 `loadTopicCandidates`（`mergedDocWhere` 已在里面收口）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIMIT = 30;

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const url = new URL(req.url);
  const exclude = url.searchParams.get("exclude")?.trim() ?? "";
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();

  const candidates = await loadTopicCandidates(prisma, user.id, { inbox: false });
  const topics = candidates
    .filter((candidate) => candidate.id !== exclude)
    .filter((candidate) => (q ? candidate.title.toLowerCase().includes(q) : true))
    .slice(0, LIMIT)
    .map((candidate) => ({
      id: candidate.id,
      title: candidate.title,
      sources: candidate.sources.length,
      tags: candidate.tags ?? [],
    }));

  return Response.json({ topics });
});
