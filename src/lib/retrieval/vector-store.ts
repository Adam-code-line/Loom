import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { updateDocumentDerived } from "@/lib/documents/derived-write";
import { docVisibleSql, docVisibleWhere, type Visibility } from "@/lib/documents/access";
import { mergedDocWhere } from "@/lib/documents/taxonomy";
import { logEvent } from "@/lib/observability";
import {
  cosineSimilarity,
  embeddingConfig,
  parseVectorJson,
  toVectorLiteral,
  type EmbeddingConfig,
} from "@/lib/context/embedding";

/**
 * 向量存储层（docs/03-文档系统与协作/上下文系统设计.md §4.2）。
 *
 * 主路 pgvector（`$queryRaw` + HNSW），降级进程内余弦（JSON 列 + JS 计算）。
 * 检索入口 `searchChunkVectors` 对调用方只暴露一个签名——两套实现可互换，
 * 扩展缺失 / 查询报错自动回落并打 `context.vector_fallback` 事件。
 *
 * pgvector 的 `embeddingVec` 列与 HNSW 索引由 `ensurePgVector()` 按部署期
 * DIM 幂等创建（维度进不了 Prisma 迁移，见 `prisma/sql/doc-chunk-vector.sql`）。
 *
 * R1 收口：从 `lib/context/` 搬入 `lib/retrieval/`（只搬不改）——写侧（`context/ingest.ts`）
 * 与读侧（`recall`）现在从同一个模块拿"向量的存与取"，不会再出现两套入口。
 */

export interface ChunkHit {
  documentId: string;
  seq: number;
  kind: string;
  text: string;
  /** 相似度 0~1（余弦）。 */
  score: number;
}

export interface RelatedDocHit {
  id: string;
  score: number;
}

/* ---------------- ensurePgVector：维度感知的幂等 DDL ---------------- */

let ensurePromise: Promise<boolean> | null = null;

/**
 * @returns pgvector 是否可用（false = 扩展缺失等，调用方走降级，不抛错）。
 * 维度不匹配**不算**降级——那是配置错误，必须抛错逼出来（静默重建会丢全库向量）。
 */
export async function ensurePgVector(): Promise<boolean> {
  if (ensurePromise) return ensurePromise;
  ensurePromise = (async () => {
    const config = embeddingConfig();
    if (!config) return false;
    try {
      await prisma.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS vector`);
      await prisma.$executeRawUnsafe(
        `ALTER TABLE "DocumentChunk" ADD COLUMN IF NOT EXISTS "embeddingVec" vector(${config.dim})`,
      );
      // 维度校验：pgvector 的 atttypmod 就是维度（vector(1024) → 1024，已实测）。
      // 列已存在但维度不同 = 部署期 DIM 变了 → 抛错，不许静默改列。
      const rows = await prisma.$queryRaw<Array<{ atttypmod: number | null }>>(
        Prisma.sql`SELECT a.atttypmod FROM pg_attribute a
          WHERE a.attrelid = '"DocumentChunk"'::regclass AND a.attname = 'embeddingVec' AND a.attnum > 0`,
      );
      const typmod = rows[0]?.atttypmod ?? null;
      if (typmod !== null && typmod > 0 && typmod !== config.dim) {
        throw new Error(
          `embeddingVec 列维度是 ${typmod}，配置 DIM=${config.dim}——换 embedding 模型必须走全量回填流程（见 prisma/sql/doc-chunk-vector.sql）`,
        );
      }
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "DocumentChunk_embeddingVec_hnsw"
          ON "DocumentChunk" USING HNSW ("embeddingVec" vector_cosine_ops)`,
      );
      return true;
    } catch (e) {
      if (e instanceof Error && e.message.includes("维度是")) throw e;
      // 扩展缺失 / 无 DDL 权限等：本次进程内记住失败，下次调用重试。
      ensurePromise = null;
      logEvent("context.vector_fallback", { stage: "ensure", reason: e instanceof Error ? e.message.slice(0, 200) : String(e) });
      return false;
    }
  })();
  return ensurePromise;
}

/* ---------------- 写入：chunk 向量 / 文档代表向量 ---------------- */

/** 把嵌入写进两处：embedding（JSON，降级路用）与 embeddingVec（pgvector 主路用）。 */
export async function persistChunkVectors(rows: Array<{ id: string; vector: number[] }>, config: EmbeddingConfig): Promise<void> {
  if (rows.length === 0) return;
  const pgvectorReady = await ensurePgVector();

  await prisma.$transaction([
    ...rows.map((row) =>
      prisma.documentChunk.update({
        where: { id: row.id },
        data: { embedding: JSON.stringify(row.vector) },
      }),
    ),
    ...(pgvectorReady
      ? rows.map((row) =>
          prisma.$executeRaw(Prisma.sql`UPDATE "DocumentChunk"
            SET "embeddingVec" = ${toVectorLiteral(row.vector)}::vector
            WHERE "id" = ${row.id}`),
        )
      : []),
  ]);
}

/** 文档代表向量（标题+summary）落 Document（§4.5 相关文档用；JSON 单份，量小进程内算就够）。 */
export async function persistDocVector(documentId: string, vector: number[], hash: string): Promise<void> {
  // 派生写通道：向量不推进 updatedAt（否则编辑器乐观锁失配，用户保存必 409）。
  await updateDocumentDerived(documentId, {
    docEmbedding: JSON.stringify(vector),
    docEmbeddingHash: hash,
  });
}

/* ---------------- 检索：pgvector 主路 + 进程内降级 ---------------- */

/**
 * 片段级向量检索：query 向量 vs chunk 向量，取 top K。
 * 可见性谓词永远经 join Document 过滤（chunk 表没有 ownerId，这条不能丢）；
 * 共享后谓词升级为"我的 OR 共享给我的"（团队协作方案 §八）。
 */
export async function searchChunkVectors(
  queryVector: number[],
  vis: Visibility,
  k: number,
): Promise<ChunkHit[]> {
  const config = embeddingConfig();
  if (!config) return [];

  try {
    const ready = await ensurePgVector();
    if (!ready) throw new Error("pgvector 不可用");
    const rows = await prisma.$queryRaw<Array<{ documentId: string; seq: number; kind: string; text: string; score: number }>>(
      Prisma.sql`SELECT c."documentId", c."seq", c."kind", c."text",
            1 - (c."embeddingVec" <=> ${toVectorLiteral(queryVector)}::vector) AS score
          FROM "DocumentChunk" c
          JOIN "Document" d ON d."id" = c."documentId"
          WHERE ${docVisibleSql(vis.userId, "view", '"d"')} AND d."inbox" = false
            AND d."mergedIntoDocId" IS NULL AND c."embeddingVec" IS NOT NULL
          ORDER BY c."embeddingVec" <=> ${toVectorLiteral(queryVector)}::vector
          LIMIT ${k}`,
    );
    return rows.map((row) => ({ ...row, score: Number(row.score) }));
  } catch (e) {
    if (e instanceof Error && e.message.includes("维度是")) throw e;
    // 维度错误以外的查询失败：降级 + 留痕（可观测性规矩）。
    logEvent("context.vector_fallback", {
      stage: "search",
      reason: e instanceof Error ? e.message.slice(0, 200) : String(e),
    });
    return searchChunkVectorsInProcess(queryVector, vis, k);
  }
}

/** 进程内 brute-force：载入可见集内全部带向量 chunk，JS 算余弦（单人规模 <100ms）。 */
async function searchChunkVectorsInProcess(queryVector: number[], vis: Visibility, k: number): Promise<ChunkHit[]> {
  const rows = await prisma.documentChunk.findMany({
    where: {
      document: { AND: [docVisibleWhere(vis), mergedDocWhere()] },
      inbox: false,
      embedding: { not: null },
    },
    select: { documentId: true, seq: true, kind: true, text: true, embedding: true },
  });
  const hits: ChunkHit[] = [];
  for (const row of rows) {
    const vector = parseVectorJson(row.embedding);
    if (!vector) continue;
    hits.push({
      documentId: row.documentId,
      seq: row.seq,
      kind: row.kind,
      text: row.text,
      score: cosineSimilarity(queryVector, vector),
    });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, k);
}

/**
 * 相关文档（§4.5）：目标文档代表向量 vs 全部文档代表向量，取最近 K 篇。
 * 查询时现算、不建边表；代表向量量小（文档级），进程内余弦足够，
 * pgvector 化是后续优化不是前置。
 */
export async function relatedDocsByVector(
  targetVector: number[],
  vis: Visibility,
  excludeId: string,
  k: number,
): Promise<RelatedDocHit[]> {
  const docs = await prisma.document.findMany({
    where: {
      AND: [docVisibleWhere(vis), mergedDocWhere()],
      inbox: false,
      docEmbedding: { not: null },
      id: { not: excludeId },
    },
    select: { id: true, docEmbedding: true },
  });
  const hits: RelatedDocHit[] = [];
  for (const doc of docs) {
    const vector = parseVectorJson(doc.docEmbedding);
    if (!vector) continue;
    hits.push({ id: doc.id, score: cosineSimilarity(targetVector, vector) });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, k);
}
