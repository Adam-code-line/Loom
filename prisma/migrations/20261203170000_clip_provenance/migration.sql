-- 外部来源 provenance（docs/外部上下文源方案.md §4.1，P0 剪藏）：
-- 外来内容的出处四件套。externalId 是幂等去重键（规范化 URL 哈希），
-- 同用户内唯一；可空 + PG 唯一索引允许多个 NULL，自有文档不受约束。
ALTER TABLE "Document" ADD COLUMN "sourceType" TEXT;
ALTER TABLE "Document" ADD COLUMN "sourceUrl" TEXT;
ALTER TABLE "Document" ADD COLUMN "externalId" TEXT;
ALTER TABLE "Document" ADD COLUMN "fetchedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Document_ownerId_externalId_key" ON "Document"("ownerId", "externalId");