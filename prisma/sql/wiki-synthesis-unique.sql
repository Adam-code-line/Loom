-- 主题页标题唯一性（Wiki 能力补强 P0-1）
--
-- 为什么是手写 SQL：Prisma schema 不支持 partial unique index（只对
-- docKind='synthesis' 生效），而普通文档同名是合法场景。
-- 执行方式与 prisma/sql/doc-kind-index.sql 一致：幂等，可重复执行。
--
-- 上线前先确认没有重复（否则建索引会失败）：
--   SELECT "ownerId", "title", count(*)
--   FROM "Document" WHERE "docKind" = 'synthesis'
--   GROUP BY 1, 2 HAVING count(*) > 1;
--
-- 冲突处理：保留更新时间最新的一篇作为正本，其余改标题或合并后重跑本脚本。

CREATE UNIQUE INDEX IF NOT EXISTS "Document_owner_synthesis_title_key"
  ON "Document" ("ownerId", "title")
  WHERE "docKind" = 'synthesis';
