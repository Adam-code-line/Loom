import { prisma } from "@/lib/db";
import { route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { buildWikiGraph } from "@/lib/wiki/graph";

/**
 * GET /api/wiki/graph —— 知识图谱数据（智库可感知方案 阶段二）。
 *
 * 节点 = 用户自己的文档（按 updatedAt 取最近 500 篇，够画也够快），
 * 边 = 四种真实来源（引用 / 标签共现 / 语义相似 / [[双链〕），派生规则见
 * `src/lib/wiki/graph.ts`。只读聚合，无写库。
 *
 * 图是查询时现算的，不落边表——个人库规模下两种派生都是毫秒级，
 * 等真实规模逼出性能问题再考虑物化（与"相关文档"现算同一取舍）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 节点上限：WebGL 画 500 节点 60fps 无压力，再多先按最近更新截断。 */
const NODE_LIMIT = 500;

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);

  const rows = await prisma.document.findMany({
    where: { ownerId: user.id },
    orderBy: { updatedAt: "desc" },
    take: NODE_LIMIT,
    select: {
      id: true,
      title: true,
      summary: true,
      docKind: true,
      inbox: true,
      sourceDocIds: true,
      tags: true,
      aiTags: true,
      docEmbedding: true,
    },
  });

  // 双链边（P3）：派生表里两端都在本图节点集的 resolved 行。
  const ids = new Set(rows.map((r) => r.id));
  const explicitLinks = await prisma.documentLink.findMany({
    where: {
      resolved: true,
      sourceId: { in: [...ids] },
      targetId: { in: [...ids] },
    },
    select: { sourceId: true, targetId: true },
    take: 2000,
  });

  return Response.json(
    buildWikiGraph(
      rows.map((row) => ({
        id: row.id,
        title: row.title,
        summary: row.summary,
        docKind: row.docKind,
        inbox: row.inbox,
        sourceDocIds: row.sourceDocIds,
        tags: row.tags,
        aiTags: row.aiTags,
        docEmbedding: row.docEmbedding,
      })),
      // targetId 非空由 resolved: true 语义保证（Prisma 类型仍带 null），收窄一次。
      { explicitLinks: explicitLinks.filter((l): l is { sourceId: string; targetId: string } => l.targetId !== null) },
    ),
  );
});
