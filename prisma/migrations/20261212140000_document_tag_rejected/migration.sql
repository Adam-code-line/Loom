-- 标签拒绝名单（docs/03-文档系统与协作/文档标签自动采用与主题编译联动方案.md §3）。
--
-- `tags` 成为唯一有效标签（人工 + AI 自动采用）；`aiTags` 降级为最近一次 AI 建议的
-- 快照；本列记录"用户删掉的 AI 标签"，让"只增不删"的自动采用不会把用户删过的标签
-- 又加回来。默认空数组，纯增列，不影响既有行。
ALTER TABLE "Document" ADD COLUMN "tagRejected" TEXT NOT NULL DEFAULT '[]';
