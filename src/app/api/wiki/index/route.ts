import { after } from "next/server";

import { jsonError, readJson, route } from "@/lib/api";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { generateIndexIntro } from "@/lib/wiki/index-intro";
import { createWikiIndex } from "@/lib/wiki/index-navigation";
import { resolveRootFolders } from "@/lib/wiki/topics";

/**
 * POST /api/wiki/index —— 新建索引（索引树可视化维护与自动归位方案 §6.1）。
 *
 * body：`{ title?, parentId?, fromFolderId?, content? }`
 *   - 手填标题是最常见的路径；
 *   - 传 `fromFolderId` 且不填标题时，用该目录的根目录名作标题
 *     （用户显式「从文件夹创建索引」，不是自动镜像）。
 *
 * 自动归位永远不走到这里：它只归入已有索引，不创建索引。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as
    | { title?: unknown; parentId?: unknown; fromFolderId?: unknown; content?: unknown }
    | null;

  const parentId =
    typeof body?.parentId === "string" && body.parentId ? body.parentId : null;
  let title = typeof body?.title === "string" ? body.title.trim() : "";

  if (!title && typeof body?.fromFolderId === "string" && body.fromFolderId) {
    const folders = await prisma.folder.findMany({
      where: { ownerId: user.id },
      select: { id: true, name: true, parentId: true },
    });
    const root = resolveRootFolders(folders).get(body.fromFolderId);
    if (!root) return jsonError("文件夹不存在", 404);
    title = root.name;
  }
  if (!title) return jsonError("缺少索引标题");
  if (title.length > 60) return jsonError("索引标题过长（上限 60 字）", 422);

  const providedContent = typeof body?.content === "string" ? body.content : undefined;
  const result = await createWikiIndex({
    ownerId: user.id,
    title,
    parentId,
    content: providedContent,
    source: "manual",
    actorId: user.id,
  });
  if (!result.ok) {
    const status = result.reason === "parent-missing" ? 404 : 422;
    return jsonError(REASON_MESSAGE[result.reason] ?? "无法创建索引", status);
  }
  // 创建后自动生成导语：只在用户没手写正文时触发——人写的正文按冻结口径
  // 对待（indexPageFreezeState = legacy），本来就轮不到 AI 覆盖。
  if (!providedContent?.trim()) {
    after(() => generateIndexIntro(user.id, result.documentId));
  }
  return Response.json(result, { status: 201 });
});

const REASON_MESSAGE: Record<string, string> = {
  "title-empty": "缺少索引标题",
  "snapshot-title": "「知识库索引」是自动生成的全局快照，不能用作索引标题",
  "document-missing": "文档不存在",
  draft: "草稿不能作为索引",
  "not-node-kind": "该文档不是索引类型",
  "parent-missing": "父索引不存在",
  "parent-draft": "父索引是草稿",
  "parent-not-index": "父节点不是索引",
  "cross-owner": "父索引不属于当前用户",
  "self-parent": "不能把索引挂到自己下面",
  cycle: "不能把索引挂到自己的后代下面",
};
