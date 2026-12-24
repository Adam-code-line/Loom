-- 批 3（A4 体检闭环）：WikiIssue 生命周期表。
--
-- 一条问题 = owner + kind + 文档 + 对端（signature 唯一）。重跑体检按 signature
-- 刷新而不是重复插入；状态 open / ignored / resolved / superseded。
-- documentId 刻意不设外键：文档删除后问题仍可作为历史线索，同步时置 superseded。
-- fixBatchId 指向 WikiIndexChange.batchId，L0 自动修复可整批撤销。

CREATE TABLE IF NOT EXISTS "WikiIssue" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "tier" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "reasons" TEXT NOT NULL DEFAULT '[]',
    "ignoredReason" TEXT,
    "fixBatchId" TEXT,
    "lastTaskId" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "ignoredAt" TIMESTAMP(3),

    CONSTRAINT "WikiIssue_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WikiIssue_ownerId_signature_key"
    ON "WikiIssue" ("ownerId", "signature");

CREATE INDEX IF NOT EXISTS "WikiIssue_ownerId_status_tier_idx"
    ON "WikiIssue" ("ownerId", "status", "tier");

CREATE INDEX IF NOT EXISTS "WikiIssue_ownerId_documentId_idx"
    ON "WikiIssue" ("ownerId", "documentId");

CREATE INDEX IF NOT EXISTS "WikiIssue_ownerId_lastSeenAt_idx"
    ON "WikiIssue" ("ownerId", "lastSeenAt");
