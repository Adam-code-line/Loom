import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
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

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const rows = await prisma.artifact.findMany({
    where: { ownerId: user.id },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return Response.json({ artifacts: rows.map(toArtifact) });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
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

  // 归属校验先于 upsert：id 由客户端生成，恶意请求可以用别人的 id 覆盖
  // （upsert 会走 update 分支）。已存在且不是你的 → 404；不存在 → 新建归你。
  const existing = await prisma.artifact.findUnique({
    where: { id: normalized.id },
    select: { ownerId: true },
  });
  if (existing && existing.ownerId !== user.id) {
    return jsonError(`工件不存在：${normalized.id}`, 404);
  }

  const row = await prisma.artifact.upsert({
    where: { id: normalized.id },
    create: { ...data, ownerId: user.id },
    update: {
      name: data.name,
      description: data.description,
      themeId: data.themeId,
      blocks: data.blocks,
    },
  });

  return Response.json({ artifact: toArtifact(row) }, { status: 201 });
});
