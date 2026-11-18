-- 团队协作 P1（docs/团队协作方案.md §5.1/§5.2/§4.3）：
--   DocumentComment（块级评论，锚点三元组定位）
--   DocumentActivity（协作活动流，写入点顺手写）
--   DocumentRevision.authorId（版本署名）
--
-- 纪律与此前相同：手写纯增量 + db execute 应用 + migrate resolve 登记；
-- 不 migrate dev（shadow 重放失败）、不 db push（会删 pgvector 列）。
-- 全部是新表/新列，不碰任何既有列。

ALTER TABLE "DocumentRevision" ADD COLUMN IF NOT EXISTS "authorId" TEXT;

CREATE TABLE IF NOT EXISTS "DocumentComment" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "blockSeq" INTEGER,
    "blockKind" TEXT,
    "blockHash" TEXT,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "mentions" TEXT NOT NULL DEFAULT '[]',
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentComment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "DocumentComment_documentId_createdAt_idx"
    ON "DocumentComment"("documentId", "createdAt");

CREATE TABLE IF NOT EXISTS "DocumentActivity" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "payload" TEXT NOT NULL DEFAULT '{}',
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentActivity_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "DocumentActivity_targetId_readAt_createdAt_idx"
    ON "DocumentActivity"("targetId", "readAt", "createdAt");
