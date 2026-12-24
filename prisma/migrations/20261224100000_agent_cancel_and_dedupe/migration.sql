-- 批 3：协作式取消 + 去重口径扩到待签收 + 提案 pending 唯一。
--
-- 1）AgentTask.cancelRequestedAt：用户请求取消 running 任务时落标记，
--    runner 在下一步前检测并自行退出（保留已产提案）。
ALTER TABLE "AgentTask" ADD COLUMN IF NOT EXISTS "cancelRequestedAt" TIMESTAMP(3);

-- 2）去重唯一索引扩到 awaiting_review（拍板 3）：手动连点体检 / 简报时复用已有
--    待签收任务，而不是再排一条。建索引前先把历史重复收敛成一条：
--    running > awaiting_review > queued 优先保留，同状态保留最早的一条，其余置 canceled。
DROP INDEX IF EXISTS "AgentTask_owner_kind_active_dedupe_key";

WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY "ownerId", kind
           ORDER BY CASE status
                      WHEN 'running' THEN 0
                      WHEN 'awaiting_review' THEN 1
                      ELSE 2
                    END,
                    "createdAt" ASC
         ) AS rn
  FROM "AgentTask"
  WHERE status IN ('queued', 'running', 'awaiting_review')
    AND kind IN ('daily_brief', 'lint_audit')
)
UPDATE "AgentTask" AS t
SET status = 'canceled', "finishedAt" = NOW()
FROM ranked
WHERE t.id = ranked.id AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "AgentTask_owner_kind_active_dedupe_key"
  ON "AgentTask" ("ownerId", "kind")
  WHERE status IN ('queued', 'running', 'awaiting_review')
    AND kind IN ('daily_brief', 'lint_audit');

-- 3）提案 pending 唯一（targetDocId 非空）：同一文档 + 同一提案类型同时只允许一条
--    待签收。先把历史重复收敛（保留最新一条，其余置 superseded），再建部分唯一索引。
WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY "ownerId", "targetDocId", kind
           ORDER BY "createdAt" DESC
         ) AS rn
  FROM "AgentProposal"
  WHERE status = 'pending' AND "targetDocId" IS NOT NULL
)
UPDATE "AgentProposal" AS p
SET status = 'superseded', "reviewedAt" = NOW()
FROM ranked
WHERE p.id = ranked.id AND ranked.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "AgentProposal_pending_target_kind_key"
  ON "AgentProposal" ("ownerId", "targetDocId", kind)
  WHERE status = 'pending' AND "targetDocId" IS NOT NULL;
