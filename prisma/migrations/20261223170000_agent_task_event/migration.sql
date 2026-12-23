-- 任务事件时间线（docs/05-对话与Agent/任务对话与对话内任务交互方案.md P2）：
-- 对话任务卡按序号增量拉取步骤摘要；只记结构与动作，不记正文。
-- IF NOT EXISTS + 约束存在性判断：允许安全重复执行。
CREATE TABLE IF NOT EXISTS "AgentTaskEvent" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentTaskEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AgentTaskEvent_taskId_ordinal_key"
    ON "AgentTaskEvent"("taskId", "ordinal");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'AgentTaskEvent_taskId_fkey'
  ) THEN
    ALTER TABLE "AgentTaskEvent"
      ADD CONSTRAINT "AgentTaskEvent_taskId_fkey"
      FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
