import { jsonError, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { toDocSummary } from "@/lib/db-mappers";
import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { findRelatedDocHits } from "@/lib/documents/related";
import { isCompiledDocKind } from "@/lib/documents/taxonomy";

/**
 * GET /api/documents/[id]/related —— 相关文档（docs/03-文档系统与协作/上下文系统设计.md §4.5）。
 *
 * 查询时现算、不建边表：目标文档的代表向量（标题+summary）与当前用户全部
 * 文档的代表向量算余弦，取最近 K 篇（排除自身）。
 *
 * 取命中 / 可见性 / 自愈补嵌的语义已抽到 `lib/documents/related`（B0），
 * Agent 的 get_related 工具复用同一入口。本路由只负责取行与装配 UI 结构。
 */

const RELATED_K = 5;

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const { id } = await ctx.params;
  const user = await requireUser(req);

  const vis = await loadVisibility(user.id);
  const { target, hit } = await findRelatedDocHits(user.id, id, RELATED_K, vis);
  // 目标文档自身必须可见（view 及以上——共享给我的文档也能看它的相关文档）。
  if (!target) return jsonError("文档不存在", 404);
  if (hit.length === 0) return Response.json({ related: [] });

  // 取行同样带谓词：向量候选集已过滤，这里是第二道（防御式，§4.2）。
  const rows = await prisma.document.findMany({
    where: { id: { in: hit.map((h) => h.id) }, ...docVisibleWhere(vis) },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const related = hit
    .map((entry) => {
      const row = byId.get(entry.id);
      if (!row) return null;
      // docKind 单独带上（智库实施方案 任务 0.3）：编译知识两类在侧栏置顶加徽标，
      // 不进共享的 DocSummary（列表行用不到，避免牵动映射与回归）。
      return { ...toDocSummary(row), docKind: row.docKind, score: Number(entry.score.toFixed(4)) };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  // 编译知识（主题页/索引页）置顶，各自组内保持相似度序。
  related.sort((a, b) => {
    const aWiki = isCompiledDocKind(a.docKind) ? 1 : 0;
    const bWiki = isCompiledDocKind(b.docKind) ? 1 : 0;
    return bWiki - aWiki;
  });

  return Response.json({ related });
});
