import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { newShareId } from "@/lib/db-mappers";
import { freezeBlockPrefsJson } from "@/lib/preferences/server";

/**
 * POST /api/publish  把工件发布成一条可分享的只读快照。
 *
 * 两个关键行为：
 *
 * 1. **快照冻结内容**。分享页读的是 Snapshot，不是 Artifact。
 *    因此作者之后继续改工件、甚至删掉它，已发出的链接看到的仍是发布那一刻的版本。
 *    如果分享页直接 join Artifact，"我改一下结果对方看到也变了"会让链接失去意义。
 *
 * 2. **重复发布复用同一个 shareId**。链接一旦发出去就可能被收藏、转发，
 *    重新发布时换 id 等于让旧链接静默失效。所以第二次发布是"就地更新快照"，
 *    语义和 Notion / Vercel 的 "republish" 一致。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = await readJson(req);
  const params = (body ?? {}) as Partial<{ artifactId: string }>;

  if (!params.artifactId) {
    return jsonError("缺少必要字段：artifactId");
  }

  // 归属校验：不能把别人的工件发布成分享页（shareId 一旦拿到就是公开入口）。
  const artifact = await prisma.artifact.findFirst({
    where: { id: params.artifactId, ownerId: user.id },
  });
  if (!artifact) {
    return jsonError(`工件不存在：${params.artifactId}`, 404);
  }

  const shareId = artifact.shareId ?? newShareId();
  const publishedAt = new Date();

  // 快照冻结偏好（§6，期⑤）：发布那一刻把发布者的块偏好冻进快照，
  // 访客看到的块配色 = 作者的偏好；链接不随作者之后改偏好漂移。
  // themeId 保留（§7.3 兼容旧链接），新字段 prefs 是偏好真源。
  const frozenPrefs = await freezeBlockPrefsJson(user.id);

  const snapshot = await prisma.snapshot.upsert({
    where: { shareId },
    create: {
      shareId,
      artifactId: artifact.id,
      title: artifact.name,
      description: artifact.description,
      themeId: artifact.themeId,
      blocks: artifact.blocks,
      prefs: frozenPrefs,
    },
    update: {
      title: artifact.name,
      description: artifact.description,
      themeId: artifact.themeId,
      blocks: artifact.blocks,
      prefs: frozenPrefs,
    },
  });

  const updated = await prisma.artifact.update({
    where: { id: artifact.id },
    data: { shareId, publishedAt },
  });

  return Response.json({
    shareId,
    url: `/p/${shareId}`,
    publishedAt: publishedAt.getTime(),
    snapshotId: snapshot.id,
    artifactUpdatedAt: updated.updatedAt.getTime(),
  });
});
