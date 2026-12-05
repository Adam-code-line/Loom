-- 评论体验 v2（docs/文档编辑器优化方案.md §五）
-- 1) 回复线程：自关联 parentId（顶层为 NULL）。
ALTER TABLE "DocumentComment" ADD COLUMN "parentId" TEXT;
-- 2) 引文锚点 v2：可读引文 + 前后文，与旧三元组双写、解析降级。
ALTER TABLE "DocumentComment" ADD COLUMN "anchorQuote" TEXT;
ALTER TABLE "DocumentComment" ADD COLUMN "anchorPrefix" TEXT;
ALTER TABLE "DocumentComment" ADD COLUMN "anchorSuffix" TEXT;

ALTER TABLE "DocumentComment"
  ADD CONSTRAINT "DocumentComment_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "DocumentComment"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "DocumentComment_parentId_idx" ON "DocumentComment"("parentId");

-- 版本字数（§6.4）：列表不再 select 正文算 chars，快照时写入；这里回填历史行。
ALTER TABLE "DocumentRevision" ADD COLUMN "chars" INTEGER NOT NULL DEFAULT 0;
UPDATE "DocumentRevision" SET "chars" = length("content");
