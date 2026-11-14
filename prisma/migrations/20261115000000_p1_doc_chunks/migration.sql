-- P1 文档切片表（docs/上下文系统设计.md §3.3）。
--
-- 为什么手写迁移：P1 实施发现 #1——非交互 shell 里 `prisma migrate dev` 被拒，
-- 流程是 `migrate diff` 生成 SQL → 手工建目录 → `migrate deploy`（CI 同路）。
-- 本文件内容与 `prisma migrate diff --from-… --to-schema-datamodel` 的输出一致。
--
-- 注意：pgvector 的 `embeddingVec` 列与 HNSW 索引**不在迁移里**——
-- 维度（DIM）是部署期 env 决定的，进不了 Prisma 迁移。
-- 由 `lib/context/vector-store.ts` 的 `ensurePgVector()` 幂等创建，
-- 语句参考 `prisma/sql/doc-chunk-vector.sql`。

-- Document 的代表向量列（§4.5 相关文档推荐）
ALTER TABLE "Document" ADD COLUMN "docEmbedding" TEXT;
ALTER TABLE "Document" ADD COLUMN "docEmbeddingHash" TEXT;

CREATE TABLE "DocumentChunk" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "embedding" TEXT,

    CONSTRAINT "DocumentChunk_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DocumentChunk_documentId_seq_idx" ON "DocumentChunk"("documentId", "seq");
CREATE INDEX "DocumentChunk_documentId_textHash_idx" ON "DocumentChunk"("documentId", "textHash");

ALTER TABLE "DocumentChunk" ADD CONSTRAINT "DocumentChunk_documentId_fkey"
  FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
