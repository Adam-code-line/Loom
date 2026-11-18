import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { docWriteData, parseBlockNodes, toDoc } from "@/lib/db-mappers";
import { scheduleSemantics } from "@/lib/context/semantics";
import { snapshotDocument } from "@/lib/documents/revisions";
import { createDoc } from "@/lib/documents/types";
import { serializeArtifactToMarkdown } from "@/lib/artifacts/serialize";

/**
 * POST /api/artifacts/[id]/to-document   存量工件一键转文档（§7.2，期⑤）。
 *
 * 这是工件退役的迁移通道：把工件的 blocks 序列化回 markdown 原文，
 * 建成一篇正式文档（可搜索、可导出、可发布），然后**删除工件**（用户
 * 拍板：转完即删，工作台存量自动清零）。两步在一个事务里——转换成功
 * 而工件还在，或者失败而两边都没动，不会出现"转了但没删"的中间态。
 *
 * ⚠️ 删除工件会级联删除它的发布快照（schema onDelete: Cascade）——
 * 已发布的分享链接会随之失效。客户端在调用前对已发布工件弹确认。
 *
 * 定稿语义与文档发布同款：建稿即存版本快照（note="转自工件"）+ 语义调度。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;

  const artifact = await prisma.artifact.findFirst({
    where: { id, ownerId: user.id },
  });
  if (!artifact) return jsonError(`工件不存在：${id}`, 404);

  const nodes = parseBlockNodes(artifact.blocks);
  const content = serializeArtifactToMarkdown(nodes);
  if (!content.trim()) {
    return jsonError("这个工件没有可转换的内容", 422);
  }

  const doc = createDoc({
    // 标题就是工件名（用户在仓库里起的名字，直接沿用到文档列表）。
    title: artifact.name.trim().slice(0, 40) || "未命名文档",
    content,
    inbox: false,
  });

  // 转换 + 删除原子化（见头部注释）；工件删除级联清掉发布快照。
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.document.create({
      data: { ...docWriteData(doc), ownerId: user.id },
    });
    await tx.artifact.delete({ where: { id: artifact.id } });
    return created;
  });

  await snapshotDocument(row.id, "转自工件", user.id);
  scheduleSemantics(row.id, 0);

  return Response.json({ document: toDoc(row) }, { status: 201 });
});
