-- 任务重跑后旧任务被取代：旧任务保留原终态（审计链不断），任务台不再把已重试的
-- 失败 / 已取消 / 已过期任务算作待处理，只留在历史区。
ALTER TABLE "AgentTask" ADD COLUMN "supersededByTaskId" TEXT;

-- 存量回填：已有重跑记录的旧任务，按同 owner + kind + goal + 同内容 scope / budget
-- 匹配其后创建的新任务（JSON 用 jsonb 比较，避免键序差异）。
UPDATE "AgentTask" AS old
SET "supersededByTaskId" = (
  SELECT newer."id"
  FROM "AgentTask" AS newer
  WHERE newer."ownerId" = old."ownerId"
    AND newer."kind" = old."kind"
    AND newer."goal" = old."goal"
    AND newer."scope"::jsonb = old."scope"::jsonb
    AND newer."budget"::jsonb = old."budget"::jsonb
    AND newer."createdAt" > old."createdAt"
  ORDER BY newer."createdAt" ASC
  LIMIT 1
)
WHERE old."status" IN ('failed', 'canceled', 'expired')
  AND EXISTS (
    SELECT 1
    FROM "AgentTask" AS newer
    WHERE newer."ownerId" = old."ownerId"
      AND newer."kind" = old."kind"
      AND newer."goal" = old."goal"
      AND newer."scope"::jsonb = old."scope"::jsonb
      AND newer."budget"::jsonb = old."budget"::jsonb
      AND newer."createdAt" > old."createdAt"
  );
