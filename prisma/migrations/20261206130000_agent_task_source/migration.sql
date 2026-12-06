-- B4：Agent 任务来源入口（对话 / 今天页 / 任务台 / 文档页 / 定时）
-- 只加带默认值的列，存量任务统一记为 unknown，不猜测历史来源。
-- IF NOT EXISTS：允许安全重复执行（本地已手工补过一次）。
ALTER TABLE "AgentTask" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'unknown';
CREATE INDEX IF NOT EXISTS "AgentTask_source_createdAt_idx" ON "AgentTask"("source", "createdAt");
