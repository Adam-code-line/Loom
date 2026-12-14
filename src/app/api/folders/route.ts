import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import {
  MAX_FOLDER_DEPTH,
  buildTree,
  flattenTree,
  folderPath,
  nextOrder,
  normalizeFolderName,
} from "@/lib/documents/folders";

/**
 * /api/folders
 *
 *   GET   整棵树 + 每个目录的文档数（一次取全：个人规模只有几十个节点）
 *   POST  新建（`{ name, parentId? }`）
 *
 * 为什么一次取全而不是按层懒加载：目录树的每个节点都要显示"这个目录下有多少份文档"，
 * 懒加载会让展开一个节点变成一次往返；几十个节点的数据量，一次取全更快也更好调试。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const [rows, grouped] = await Promise.all([
    prisma.folder.findMany({
      where: { ownerId: user.id },
      orderBy: [{ order: "asc" }, { name: "asc" }],
      select: { id: true, name: true, parentId: true, order: true },
    }),
    // 目录计数也只数自己的文档（归 groupBy 加 where）。
    prisma.document.groupBy({
      by: ["folderId"],
      where: { ownerId: user.id },
      _count: { _all: true },
    }),
  ]);

  /** 直属文档数：树节点只显示直属，子目录的数不算进来（那样会重复计数）。 */
  const counts: Record<string, number> = {};
  for (const item of grouped) {
    if (item.folderId) counts[item.folderId] = item._count._all;
  }

  const folders = flattenTree(buildTree(rows)).map((node) => ({
    id: node.id,
    name: node.name,
    parentId: node.parentId,
    depth: node.depth,
  }));

  return Response.json({ folders, counts });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{ name: string; parentId: string | null }> | null;
  const name = normalizeFolderName(body?.name ?? "");
  if (!name) return jsonError("文件夹名不能为空");

  const parentId = body?.parentId ?? null;
  const rows = await prisma.folder.findMany({
    where: { ownerId: user.id },
    select: { id: true, name: true, parentId: true, order: true },
  });

  if (parentId) {
    if (!rows.some((row) => row.id === parentId)) return jsonError("父文件夹不存在", 404);
    if (folderPath(rows, parentId).length >= MAX_FOLDER_DEPTH) {
      return jsonError(`文件夹最多 ${MAX_FOLDER_DEPTH} 层`);
    }
  }

  const row = await prisma.folder.create({
    data: { name, parentId, order: nextOrder(rows, parentId), ownerId: user.id },
    select: { id: true, name: true, parentId: true, order: true },
  });

  return Response.json({ folder: row }, { status: 201 });
});
