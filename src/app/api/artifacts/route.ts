import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { artifactWriteData, toArtifact } from "@/lib/db-mappers";
import type { Artifact, ArtifactBlockNode } from "@/lib/artifacts/types";

/**
 * GET  /api/artifacts   工件列表（项目页用）
 * POST /api/artifacts   新建 / 覆盖写入工件
 *
 * POST 用 upsert 而不是 create：工件 id 由客户端生成（"提升为工件"时本地就已经
 * 有了完整对象，用户要立刻进入工作台继续改），客户端提交是"把我这一版存下来"，
 * 而不是"帮我生成一个 id"。因此重复提交同一份数据是幂等的，符合直觉。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (): Promise<Response> => {
  const rows = await prisma.artifact.findMany({
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return Response.json({ artifacts: rows.map(toArtifact) });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const body = await readJson(req);
  const artifact = body as Partial<Artifact> | null;

  if (!artifact?.id || typeof artifact.id !== "string") {
    return jsonError("缺少必要字段：id");
  }

  const blocks: ArtifactBlockNode[] = Array.isArray(artifact.blocks)
    ? artifact.blocks
    : [];

  const normalized: Artifact = {
    id: artifact.id,
    name: artifact.name?.trim() || "未命名工件",
    description: artifact.description ?? "",
    themeId: artifact.themeId || "slate",
    blocks,
    createdAt: artifact.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };

  const data = artifactWriteData(normalized);
  const row = await prisma.artifact.upsert({
    where: { id: normalized.id },
    create: data,
    update: {
      name: data.name,
      description: data.description,
      themeId: data.themeId,
      blocks: data.blocks,
    },
  });

  return Response.json({ artifact: toArtifact(row) }, { status: 201 });
});
