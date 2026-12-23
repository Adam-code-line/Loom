-- 任务对话分流（docs/05-对话与Agent/任务对话与对话内任务交互方案.md P1）：
-- 会话类型 chat | task（默认 chat，存量不追溯改标）；任务反向关联发起会话（可空）。
-- IF NOT EXISTS：允许安全重复执行（本地已手工补过一次也不报错）。
ALTER TABLE "Conversation" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'chat';
CREATE INDEX IF NOT EXISTS "Conversation_ownerId_kind_updatedAt_idx" ON "Conversation"("ownerId", "kind", "updatedAt");

ALTER TABLE "AgentTask" ADD COLUMN IF NOT EXISTS "conversationId" TEXT;
CREATE INDEX IF NOT EXISTS "AgentTask_conversationId_createdAt_idx" ON "AgentTask"("conversationId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'AgentTask_conversationId_fkey'
  ) THEN
    ALTER TABLE "AgentTask"
      ADD CONSTRAINT "AgentTask_conversationId_fkey"
      FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
