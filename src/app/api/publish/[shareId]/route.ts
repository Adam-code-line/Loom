import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { parseBlockNodes } from "@/lib/db-mappers";

/**
 * GET /api/publish/[shareId]  读取一条分享快照（纯只读）。
 *
 * 这里刻意**不**累加浏览量。views 的语义是"分享页被打开了多少次"，
 * 因此只在 /p/[shareId] 页面渲染时自增；若这里也加一次，
 * 任何一次接口轮询、预取、或第三方抓取都会污染这个数字。
 * 让读接口保持幂等，计数归页面，边界才清晰。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ shareId: string }> };

export const GET = route(async (_req: Request, ctx: Ctx): Promise<Response> => {
  const { shareId } = await ctx.params;

  const snapshot = await prisma.snapshot.findUnique({ where: { shareId } });
  if (!snapshot) return jsonError(`分享不存在或已撤销：${shareId}`, 404);

  return Response.json({
    snapshot: {
      shareId: snapshot.shareId,
      artifactId: snapshot.artifactId,
      title: snapshot.title,
      description: snapshot.description,
      themeId: snapshot.themeId,
      blocks: parseBlockNodes(snapshot.blocks),
      createdAt: snapshot.createdAt.getTime(),
      views: snapshot.views,
    },
  });
});
