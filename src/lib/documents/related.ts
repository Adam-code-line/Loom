import { embedText, embeddingAvailable } from "@/lib/context/embedding";
import { buildDocRepText } from "@/lib/context/ingest";
import { hashContent } from "@/lib/context/semantics";
import { relatedDocsByVector, type RelatedDocHit } from "@/lib/context/vector-store";
import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility, type Visibility } from "@/lib/documents/access";
import { updateDocumentDerived } from "@/lib/documents/derived-write";
import { logEvent } from "@/lib/observability";

/**
 * 相关文档检索的共享入口（B0 抽出）。
 *
 * 原来只有 `GET /api/documents/[id]/related` 在用；Agent 的 `get_related` 工具
 * 需要同一套语义（可见性 → 代表向量 → 向量近邻 → 自愈补嵌），于是把"取命中"
 * 抽到这里，路由与工具各自按需取行、拼装输出。
 *
 * 自愈：文档还没嵌过代表向量（回填没跑到 / embedding 当时没配）时，
 * 若 embedding 现在可用就当场补嵌再算——点一次就补一次，不需要手动回填。
 */

export interface RelatedDocTarget {
  id: string;
  title: string;
  inbox: boolean;
}

export interface RelatedDocHits {
  /** 目标文档（不存在或不可见时为 null）。 */
  target: RelatedDocTarget | null;
  hit: RelatedDocHit[];
  visibility: Visibility;
}

export async function findRelatedDocHits(
  ownerId: string,
  docId: string,
  k: number,
  visibility?: Visibility,
): Promise<RelatedDocHits> {
  const vis = visibility ?? (await loadVisibility(ownerId));
  const doc = await prisma.document.findFirst({
    where: { AND: [{ id: docId }, docVisibleWhere(vis, "view")] },
    select: {
      id: true,
      title: true,
      summary: true,
      inbox: true,
      docEmbedding: true,
    },
  });
  if (!doc) return { target: null, hit: [], visibility: vis };

  const target: RelatedDocTarget = { id: doc.id, title: doc.title, inbox: doc.inbox };
  // 草稿尚未定型，不参与"相关文档"推荐（与既有路由口径一致）。
  if (doc.inbox) return { target, hit: [], visibility: vis };

  let vector = parseVector(doc.docEmbedding);
  if (!vector && embeddingAvailable()) {
    try {
      const repText = buildDocRepText(doc.title, doc.summary);
      vector = await embedText(repText);
      await updateDocumentDerived(doc.id, {
        docEmbedding: JSON.stringify(vector),
        docEmbeddingHash: hashContent(repText),
      });
    } catch (e) {
      logEvent("context.vector_fallback", {
        stage: "related_embed",
        reason: (e as Error).message.slice(0, 160),
      });
      return { target, hit: [], visibility: vis };
    }
  }
  if (!vector) return { target, hit: [], visibility: vis };

  const hit = await relatedDocsByVector(vector, vis, doc.id, k);
  return { target, hit, visibility: vis };
}

function parseVector(raw: string | null): number[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.every((n) => typeof n === "number")
      ? (parsed as number[])
      : null;
  } catch {
    return null;
  }
}
