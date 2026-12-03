-- Agent 任务与提案（docs/Agent编排方案.md §4，A0）
-- 任务 = 一次指令的执行记录；提案 = 一条待签收的变更意图（接受才落库）。

CREATE TABLE "AgentTask" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "goal" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT '{}',
    "budget" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "trigger" TEXT NOT NULL DEFAULT 'manual',
    "providerId" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "output" TEXT NOT NULL DEFAULT '{}',
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentTask_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentProposal" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "targetDocId" TEXT,
    "baseUpdatedAt" BIGINT,
    "payload" TEXT NOT NULL DEFAULT '{}',
    "rationale" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "appliedDocId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentProposal_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AgentTask_ownerId_status_createdAt_idx" ON "AgentTask"("ownerId", "status", "createdAt");
CREATE INDEX "AgentTask_status_createdAt_idx" ON "AgentTask"("status", "createdAt");
CREATE INDEX "AgentProposal_taskId_idx" ON "AgentProposal"("taskId");
CREATE INDEX "AgentProposal_ownerId_status_createdAt_idx" ON "AgentProposal"("ownerId", "status", "createdAt");

ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentProposal" ADD CONSTRAINT "AgentProposal_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
