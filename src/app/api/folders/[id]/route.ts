import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import {
  canMoveFolder,
  descendantIds,
  normalizeFolderName,
} from "@/lib/documents/folders";

/**
 * /api/folders/[id]
 *
 *   PATCH  改名 / 换父目录（`{ name?, parentId? }`，`parentId: null` 移到根）
 *   DELETE 删除目录
 *
 * 删除语义（方案 §7 问题 1 的决定）：
 *   - 子目录**级联删除**（数据库里 `Folder.parent` 是 `onDelete: Cascade`）；
 *   - 目录里的文档**移回根**（`Document.folder` 是 `onDelete: SetNull`）。
 * 文档不会被删——这是"整理"和"删除"的分界线，越界一次就没人敢用目录了。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const body = (await readJson(req)) as Partial<{
    name: string;
    parentId: string | null;
  }> | null;

  // 目录树操作都只在"自己的树"里做（父目录校验同样按 ownerId 过滤）。
  const rows = await prisma.folder.findMany({
    where: { ownerId: user.id },
    select: { id: true, name: true, parentId: true, order: true },
  });
  if (!rows.some((row) => row.id === id)) return jsonError("文件夹不存在", 404);

  const data: { name?: string; parentId?: string | null } = {};

  if (typeof body?.name === "string") {
    const name = normalizeFolderName(body.name);
    if (!name) return jsonError("文件夹名不能为空");
    data.name = name;
  }

  if (body && "parentId" in body) {
    const parentId = body.parentId ?? null;
    const check = canMoveFolder(rows, id, parentId);
    if (!check.ok) return jsonError(check.reason, 422);
    data.parentId = parentId;
  }

  if (Object.keys(data).length === 0) {
    return jsonError("没有可更新的字段（name / parentId）");
  }

  const row = await prisma.folder.update({
    where: { id },
    data,
    select: { id: true, name: true, parentId: true, order: true },
  });

  return Response.json({ folder: row });
});

export const DELETE = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  const rows = await prisma.folder.findMany({
    where: { ownerId: user.id },
    select: { id: true, name: true, parentId: true, order: true },
  });
  if (!rows.some((row) => row.id === id)) return jsonError("文件夹不存在", 404);

  const ids = descendantIds(rows, id);
  const docs = await prisma.document.count({
    where: { folderId: { in: ids }, ownerId: user.id },
  });

  // 先删父：子目录靠数据库的级联一起走，文档靠 SetNull 回根。
  await prisma.folder.delete({ where: { id } });

  return Response.json({ ok: true, deletedFolders: ids.length, docsMovedToRoot: docs });
});
