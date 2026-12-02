import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { toDocSummary } from "@/lib/db-mappers";
import { prisma } from "@/lib/db";
import { updateDocumentDerived } from "@/lib/documents/derived-write";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { logEvent } from "@/lib/observability";
import { embedText, embeddingAvailable } from "@/lib/context/embedding";
import { relatedDocsByVector } from "@/lib/context/vector-store";
import { buildDocRepText } from "@/lib/context/ingest";
import { hashContent } from "@/lib/context/semantics";

/**
 * GET /api/documents/[id]/related —— 相关文档（docs/上下文系统设计.md §4.5）。
 *
 * 查询时现算、不建边表：目标文档的代表向量（标题+summary）与当前用户全部
 * 文档的代表向量算余弦，取最近 K 篇（排除自身）。
 *
 * 自愈：文档还没嵌过代表向量（回填没跑到 / embedding 当时没配）时，
 * 若 embedding 现在可用就当场补嵌再算——用户点一次侧栏就补一次，不需要手动回填。
 */

const RELATED_K = 5;

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const { id } = await ctx.params;
  const user = await requireUser(req);

  const doc = await prisma.document.findUnique({
    where: { id },
    select: {
      id: true,
      ownerId: true,
      title: true,
      summary: true,
      inbox: true,
      docEmbedding: true,
      docEmbeddingHash: true,
    },
  });
  // 目标文档自身必须可见（view 及以上——共享给我的文档也能看它的相关文档）。
  const vis = await loadVisibility(user.id);
  const visible = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis) },
    select: { id: true },
  });
  if (!doc || !visible) return jsonError("文档不存在", 404);
  if (doc.inbox) return Response.json({ related: [] });

  let vector = (() => {
    try {
      const parsed = JSON.parse(doc.docEmbedding ?? "null") as unknown;
      return Array.isArray(parsed) && parsed.every((n) => typeof n === "number") ? (parsed as number[]) : null;
    } catch {
      return null;
    }
  })();

  // 自愈补嵌：向量缺失 + embedding 可用 → 当场嵌一份存回去。
  if (!vector && embeddingAvailable()) {
    try {
      const repText = buildDocRepText(doc.title, doc.summary);
      vector = await embedText(repText);
      await updateDocumentDerived(id, {
        docEmbedding: JSON.stringify(vector),
        docEmbeddingHash: hashContent(repText),
      });
    } catch (e) {
      logEvent("context.vector_fallback", {
        stage: "related_embed",
        reason: (e as Error).message.slice(0, 160),
      });
      return Response.json({ related: [] });
    }
  }
  if (!vector) return Response.json({ related: [] });

  const hits = await relatedDocsByVector(vector, vis, id, RELATED_K);
  if (hits.length === 0) return Response.json({ related: [] });

  // 取行同样带谓词：向量候选集已过滤，这里是第二道（防御式，§4.2）。
  const rows = await prisma.document.findMany({
    where: { id: { in: hits.map((h) => h.id) }, ...docVisibleWhere(vis) },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const related = hits
    .map((hit) => {
      const row = byId.get(hit.id);
      if (!row) return null;
      // docKind 单独带上（智库实施方案 任务 0.3）：编译知识两类在侧栏置顶加徽标，
      // 不进共享的 DocSummary（列表行用不到，避免牵动映射与回归）。
      return { ...toDocSummary(row), docKind: row.docKind, score: Number(hit.score.toFixed(4)) };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  // 编译知识（主题页/索引页）置顶，各自组内保持相似度序。
  related.sort((a, b) => {
    const aWiki = a.docKind === "index" || a.docKind === "synthesis" ? 1 : 0;
    const bWiki = b.docKind === "index" || b.docKind === "synthesis" ? 1 : 0;
    return bWiki - aWiki;
  });

  return Response.json({ related });
});
