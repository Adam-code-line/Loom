import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { toArtifact } from "@/lib/db-mappers";
import type { ArtifactBlockNode } from "@/lib/artifacts/types";

/**
 * /api/artifacts/[id]
 *
 *   GET    读取单个工件（工作台刷新时恢复）。
 *   PATCH  局部更新（name / description / themeId / blocks）。
 *   DELETE 删除工件；若已发布，快照会因 onDelete: Cascade 一起消失
 *          —— 这是刻意的：分享页展示的内容属于该工件，工件没了就不该留下孤儿页面。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const row = await prisma.artifact.findFirst({ where: { id, ownerId: user.id } });
  if (!row) return jsonError(`工件不存在：${id}`, 404);
  return Response.json({ artifact: toArtifact(row) });
});

export const PATCH = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const body = await readJson(req);
  const params = (body ?? {}) as Partial<{
    name: string;
    description: string;
    themeId: string;
    blocks: ArtifactBlockNode[];
  }>;

  const data: Record<string, unknown> = {};
  if (typeof params.name === "string" && params.name.trim()) {
    data.name = params.name.trim().slice(0, 80);
  }
  if (typeof params.description === "string") {
    data.description = params.description;
  }
  if (typeof params.themeId === "string" && params.themeId) {
    data.themeId = params.themeId;
  }
  if (Array.isArray(params.blocks)) {
    data.blocks = JSON.stringify(params.blocks);
  }
  if (Object.keys(data).length === 0) {
    return jsonError("没有可更新的字段（name / description / themeId / blocks）");
  }

  // 先验归属再改（不是你的工件 = 不存在）。
  const owned = await prisma.artifact.findFirst({
    where: { id, ownerId: user.id },
    select: { id: true },
  });
  if (!owned) return jsonError(`工件不存在：${id}`, 404);

  const row = await prisma.artifact.update({ where: { id }, data });
  return Response.json({ artifact: toArtifact(row) });
});

export const DELETE = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const result = await prisma.artifact.deleteMany({ where: { id, ownerId: user.id } });
  if (result.count === 0) return jsonError(`工件不存在：${id}`, 404);
  return Response.json({ ok: true });
});
