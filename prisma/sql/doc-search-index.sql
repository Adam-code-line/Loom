-- 文档全文检索的表达式索引（P2）。
--
-- 为什么不在 schema.prisma 里定义：Prisma 不支持**表达式**索引（只支持列索引），
-- 而搜索要靠 `to_tsvector(...)` 上的 GIN，否则每次查询都是顺序扫描。
--
-- 为什么第一参数要写 `'simple'::regconfig`：`to_tsvector(text, text)` 是 STABLE，
-- 索引表达式只接受 IMMUTABLE 函数；显式 cast 到 regconfig 走的才是 immutable 的那个重载。
-- 查询侧必须写成**一模一样**的表达式，否则规划器认不出索引。
--
-- 切词在应用侧做（`lib/search/tokenize.ts`）：PG 自带分词不切中文，
-- 装 zhparser 在 Windows 上是部署负担。
--
-- 幂等：重复执行不会报错。
CREATE INDEX IF NOT EXISTS "Document_searchText_gin"
  ON "Document" USING GIN (to_tsvector('simple'::regconfig, "searchText"));
