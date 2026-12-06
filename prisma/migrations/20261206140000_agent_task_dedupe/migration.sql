-- B5：简报 / 体检在飞去重。
--
-- 1）先把历史重复收敛成一条，避免建索引失败：
--    running 优先保留（已经占着 worker），同状态保留最早创建的一条；
--    其余置为 canceled（保留行，不静默删除）。
WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY "ownerId", kind
           ORDER BY CASE WHEN status = 'running' THEN 0 ELSE 1 END, "createdAt" ASC
         ) AS rn
  FROM "AgentTask"
  WHERE status IN ('queued', 'running')
    AND kind IN ('daily_brief', 'lint_audit')
)
UPDATE "AgentTask" AS t
SET status = 'canceled', "finishedAt" = NOW()
FROM ranked
WHERE t.id = ranked.id AND ranked.rn > 1;

-- 2）同一 owner + kind 在飞最多一条（只约束会重复产出同一份结果的 kind）。
--    Prisma schema 无法表达部分索引，口径见 src/lib/agent/queue.ts 的 DEDUPE_KINDS。
CREATE UNIQUE INDEX IF NOT EXISTS "AgentTask_owner_kind_active_dedupe_key"
  ON "AgentTask" ("ownerId", "kind")
  WHERE status IN ('queued', 'running') AND kind IN ('daily_brief', 'lint_audit');
