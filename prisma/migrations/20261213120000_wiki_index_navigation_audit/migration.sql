-- 索引树可视化维护与自动归位（docs/04-知识区与Wiki/索引树可视化维护与自动归位方案.md §3.3 / §3.4）。
--
-- managedBy：这个导航位置最后由谁决定。自动归位只动 auto / 未放置节点，
-- 不搬 manual；locked = true 时自动任务与 Agent 提案一律跳过。
-- WikiIndexChange：导航变更不产生文档版本，用一张轻量审计表支撑「按批次撤销」。
ALTER TABLE "WikiIndexNode" ADD COLUMN "managedBy" TEXT NOT NULL DEFAULT 'backfill';
ALTER TABLE "WikiIndexNode" ADD COLUMN "locked" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "WikiIndexChange" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "beforeParentId" TEXT,
    "afterParentId" TEXT,
    "beforePosition" INTEGER,
    "afterPosition" INTEGER,
    "source" TEXT NOT NULL,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WikiIndexChange_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "WikiIndexChange_ownerId_createdAt_idx" ON "WikiIndexChange"("ownerId", "createdAt");
CREATE INDEX "WikiIndexChange_batchId_idx" ON "WikiIndexChange"("batchId");
