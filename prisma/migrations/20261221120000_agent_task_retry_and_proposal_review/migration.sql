-- 补迁移：B2 提案审阅字段 + B4 任务重试/优先级/租约字段（改 schema 时漏了迁移文件）。
--
-- 生产走 prisma migrate deploy，缺这份迁移时空库会少这几列，worker 轮询直接报列不存在
-- （AgentTask.attempts / priority / leaseOwner、AgentProposal.editedAtReview / rejectReason）。
-- 纯增列，全部带默认值，不影响既有行。
ALTER TABLE "AgentProposal" ADD COLUMN     "editedAtReview" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "rejectReason" TEXT;

ALTER TABLE "AgentTask" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "leaseOwner" TEXT,
ADD COLUMN     "priority" INTEGER NOT NULL DEFAULT 0;
