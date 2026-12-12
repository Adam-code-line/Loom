import { prisma } from "@/lib/db";
import { route } from "@/lib/api";
import { COMPILED_DOC_KINDS } from "@/lib/documents/taxonomy";
import { requireUser } from "@/lib/session";
import type { WikiStats } from "@/lib/wiki/seed-prompts";

/**
 * GET /api/wiki/stats —— 智库状态行（可感知方案 B）的数据源。
 *
 * 一次聚合查完三样：编译知识两类计数、全部文档数、最近整理时间。
 * 只读、无正文，个人库规模下毫秒级；对话空状态与 /docs 共用这一条。
 *
 * 为什么单独开端点而不塞进 /api/documents 列表：状态行是"欢迎区每次进入
 * 都要看一眼"的东西，列表接口带正文摘要太重，职责也不同。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);

  const [synthesis, index, docCount, lastWiki] = await Promise.all([
    prisma.document.count({ where: { ownerId: user.id, docKind: "synthesis" } }),
    prisma.document.count({ where: { ownerId: user.id, docKind: "index" } }),
    prisma.document.count({ where: { ownerId: user.id } }),
    // "最近整理"只看编译知识两类（普通定稿不算"整理"）；count>0 才有意义。
    prisma.document.findFirst({
      where: { ownerId: user.id, docKind: { in: [...COMPILED_DOC_KINDS] } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ]);

  const stats: WikiStats = {
    synthesisCount: synthesis,
    indexCount: index,
    docCount,
    lastIngestAt: lastWiki?.createdAt.toISOString() ?? null,
  };
  return Response.json(stats);
});
