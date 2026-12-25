-- 主题页合并重定向（docs/04-知识区与Wiki/主题页重复编译防护与合并方案.md §4.5）。
--
-- mergedIntoDocId 非空 = 这篇主题页已被并入另一篇：正文与版本全部保留，
-- 读路径统一跳转目标页（`lib/documents/taxonomy.ts` 的 mergedDocWhere 是唯一过滤口径），
-- 双链按标题仍能解析到它，因此不需要跨文档改写正文。
-- 刻意不设外键：目标页被删时读路径回落为本页，不级联删除历史与评论。

ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "mergedIntoDocId" TEXT;

CREATE INDEX IF NOT EXISTS "Document_mergedIntoDocId_idx"
    ON "Document" ("mergedIntoDocId");
