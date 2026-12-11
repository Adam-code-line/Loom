import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { scheduleSemantics } from "@/lib/context/semantics";
import { updateDocumentDerived } from "@/lib/documents/derived-write";

/**
 * POST /api/documents/[id]/semantics
 *
 * 手动触发语义字段重生成（docs/03-文档系统与协作/上下文系统设计.md §3.2 触发点④）。
 *
 * 实现：把 `semanticsHash` 清空再调度——哈希判据就会认为"内容变了"，
 * 生成流程照常跑。**人工接管的字段仍然不会被覆盖**（判据在 runSemantics
 * 的落库前重读，不在这里清 manual 标记——那是"永久停止自动覆盖"的承诺）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const doc = await prisma.document.findFirst({ where: { id, ownerId: user.id } });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);
  if (doc.inbox) return jsonError("草稿不生成语义字段", 422);

  // 派生写通道：清哈希不推进 updatedAt（否则触发重生成的同时把乐观锁搞失配）。
  await updateDocumentDerived(id, { semanticsHash: "" });
  scheduleSemantics(id, 0);
  return Response.json({ ok: true });
});
