-- P1 文档切片的 pgvector 列与索引（docs/上下文系统设计.md §4.2）。
--
-- ⚠️ 本文件**不用于手工执行**：`embeddingVec` 的维度（DIM）由部署期
-- `CUSTOM_OPENAI_EMBEDDING_DIM`（缺省 1024，bge-m3）决定，进不了 Prisma 迁移。
-- `lib/context/vector-store.ts` 的 `ensurePgVector()` 会在运行期用**相同语句**、
-- 按实际 DIM 插值幂等执行（`IF NOT EXISTS` / `IF NOT EXISTS` + DO 块判存在）。
--
-- 与 `doc-search-index.sql` 的差别：那份是纯静态表达式索引，手工跑没问题；
-- 这份带参数化维度，所以"文档 + 运行期执行"双轨。改这里的语句时必须同步改
-- `vector-store.ts`——两处不一致会导致索引列与查询列对不上。
--
-- 为什么维度不能变更：换 embedding 模型 = 维度变 = 全库向量作废重算。
-- HNSW 索引建好后再改维度需要 DROP 列重建，ensurePgVector 检测到维度不匹配
-- 时会**拒绝改列并报错**（而不是静默重建），逼运维走"换 DIM = 全量回填"流程。

CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE "DocumentChunk" ADD COLUMN IF NOT EXISTS "embeddingVec" vector(DIM);

-- 余弦距离（cosine）是文本检索的标准选择；HNSW 是 ANN 索引。
-- opsclass 必须与查询运算符一致（<=> cosine），否则不走索引。
CREATE INDEX IF NOT EXISTS "DocumentChunk_embeddingVec_hnsw"
  ON "DocumentChunk" USING HNSW ("embeddingVec" vector_cosine_ops);
