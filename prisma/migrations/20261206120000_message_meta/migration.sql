-- B2：对话消息附加状态（任务卡回流）
-- 写法与既有增量迁移一致：只加可空列，不改正文，不重建块索引。
-- IF NOT EXISTS：允许安全重复执行（本地已手工补过一次）。
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "meta" TEXT;
