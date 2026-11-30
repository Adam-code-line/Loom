-- Document 的 (ownerId, docKind) 复合索引（智库实施方案 任务 0.1c）。
-- 服务 /docs 的 ?kind= 类型筛选与检索的 docKind 过滤（src/lib/documents/search.ts）。
--
-- 为什么手写而不是进 Prisma 迁移：migrate 的影子库对历史迁移链回放失败（既有状况），
-- 而 db:push 会连带删掉运行期 ensurePgVector() 建的 embeddingVec 列（丢向量，不可接受）。
-- 沿用 doc-search-index.sql 的先例：手写 SQL、幂等、注释里说清来龙去脉。
--
-- 幂等：重复执行不会报错。
CREATE INDEX IF NOT EXISTS "Document_ownerId_docKind_idx"
  ON "Document"("ownerId", "docKind");
