-- P3-2：高频引用统计（近 30 天助手消息）需要按 role + createdAt 过滤，
-- 避免每次打开任务台/今日页都全表扫 Message。
CREATE INDEX IF NOT EXISTS "Message_role_createdAt_idx"
  ON "Message" ("role", "createdAt");
