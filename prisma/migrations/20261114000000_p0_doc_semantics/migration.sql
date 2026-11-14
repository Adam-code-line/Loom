-- P0 文档语义化字段（docs/上下文系统设计.md §3.2）。
--
-- 为什么手写迁移：P1 实施发现 #1——非交互 shell 里 `prisma migrate dev` 被拒，
-- 流程是 `migrate diff` 生成 SQL → 手工建目录 → `migrate deploy`（CI 同路）。
-- 本文件内容与 `prisma migrate diff --from-… --to-schema-datamodel` 的输出一致。
--
-- 全部是加列（带默认值），存量行自动填默认值，无需回填数据。

ALTER TABLE "Document" ADD COLUMN "summary" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Document" ADD COLUMN "aiTags" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "Document" ADD COLUMN "docKind" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Document" ADD COLUMN "semanticsHash" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Document" ADD COLUMN "summaryManual" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Document" ADD COLUMN "aiTagsManual" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Document" ADD COLUMN "docKindManual" BOOLEAN NOT NULL DEFAULT false;
