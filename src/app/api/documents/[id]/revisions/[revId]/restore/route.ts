import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { deriveDocumentBlocks, parseStringArray, toDoc } from "@/lib/db-mappers";
import { scheduleSemantics } from "@/lib/context/semantics";
import { snapshotDocument } from "@/lib/documents/revisions";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { buildSearchText } from "@/lib/search/tokenize";
import { recordContentUpdate } from "@/lib/wiki/updates-record";

/**
 * POST /api/documents/[id]/revisions/[revId]/restore
 *
 * 回滚到某个版本。三件事的顺序很重要：
 *
 *  1. **先把当前内容存成一条版本**（备注"回滚前"）——回滚本身也必须可撤回，
 *     否则"点错了"就真的找不回来了；
 *  2. 用目标版本的 content 覆盖当前文档（blocks / searchText 一起重算）；
 *  3. 返回最新文档，客户端直接替换编辑器里的内容。
 *
 * `baseUpdatedAt` 可选：带了就按乐观锁校验，避免把别人刚写的内容静默盖掉。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; revId: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id, revId } = await ctx.params;
  const body = (await readJson(req)) as Partial<{ baseUpdatedAt: number }> | null;

  const [doc, revision] = await Promise.all([
    prisma.document.findFirst({ where: { id, ownerId: user.id } }),
    prisma.documentRevision.findFirst({
      where: { id: revId, documentId: id, document: { ownerId: user.id } },
      select: { id: true, content: true, blocks: true },
    }),
  ]);
  if (!doc) return jsonError(`文档不存在：${id}`, 404);
  if (!revision) return jsonError("版本不存在", 404);

  if (
    typeof body?.baseUpdatedAt === "number" &&
    doc.updatedAt.getTime() !== body.baseUpdatedAt
  ) {
    return Response.json(
      { error: "这份文档在别处改过了", document: toDoc(doc) },
      { status: 409 },
    );
  }

  await snapshotDocument(id, "回滚前", user.id);

  const updated = await prisma.document.update({
    where: { id },
    data: {
      content: revision.content,
      // 老版本的 blocks 可能来自旧解析器：能用就用，坏了就按当前规则重算。
      blocks: revision.blocks || deriveDocumentBlocks(revision.content),
      searchText: buildSearchText({
        title: doc.title,
        content: revision.content,
        summary: doc.summary,
        tags: parseStringArray(doc.tags),
      }),
    },
  });

  // 回滚 = content 变了：语义字段按新内容重生成（哈希判据防止没变化时白跑）。
  scheduleSemantics(id, 0);
  // content 回到旧版本 → 双链派生表也回到那个版本的出链（P3）。
  await syncDocumentLinks(id, user.id, updated.content);
  await recordContentUpdate({
    ownerId: user.id,
    documentId: id,
    docKind: updated.docKind,
    inbox: updated.inbox,
    before: {
      title: doc.title,
      content: doc.content,
      sourceDocIds: parseStringArray(doc.sourceDocIds),
    },
    after: {
      title: updated.title,
      content: updated.content,
      sourceDocIds: parseStringArray(updated.sourceDocIds),
    },
    via: "restore",
    actorId: user.id,
  });
  return Response.json({ document: toDoc(updated) });
});
