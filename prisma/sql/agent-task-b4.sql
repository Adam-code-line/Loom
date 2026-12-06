-- AgentTask 小补字段（docs/Agent编排优化建议.md §十 B4-4）。
-- 增量列：不跑 `prisma db push`（会尝试删除 pgvector 列 embeddingVec），
-- 用 `npx prisma db execute --file prisma/sql/agent-task-b4.sql --schema prisma/schema.prisma` 落地。
ALTER TABLE "AgentTask" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AgentTask" ADD COLUMN IF NOT EXISTS "priority" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AgentTask" ADD COLUMN IF NOT EXISTS "leaseOwner" TEXT;
