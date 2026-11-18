import { prisma } from "@/lib/db";
import { route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { toArtifact } from "@/lib/db-mappers";

/**
 * GET /api/artifacts   工件列表（项目页用）。
 *
 * 工件退役（§7.1，期⑤）：**创建端点已随「转工件」入口一并退役**——
 * 新工件无处产生，这里只剩存量列表的读取。存量经工作台的「转为文档」
 * 迁移（/api/artifacts/[id]/to-document），迁完后的裁表批次再收掉整个
 * 实体与这条路由。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const rows = await prisma.artifact.findMany({
    where: { ownerId: user.id },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return Response.json({ artifacts: rows.map(toArtifact) });
});
