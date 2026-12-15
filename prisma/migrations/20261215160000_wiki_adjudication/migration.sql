-- 待裁决去重记录（docs/00-总览与理念/第二大脑能力补全方案.md F2）。
--
-- 检测结果（疑似矛盾 / 「## 待确认」/ 正文标记）不落库，仍是唯一事实源；
-- 这张表只记「某人对某条检测结果做过的裁决」，用于过滤不再出现。
-- key 是检测输入（docId + 摘录）的确定性哈希；原文变更后 key 变化，会重新待裁决。
CREATE TABLE "WikiAdjudication" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "itemKind" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "actorId" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WikiAdjudication_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WikiAdjudication_ownerId_key_key" ON "WikiAdjudication"("ownerId", "key");
CREATE INDEX "WikiAdjudication_ownerId_decidedAt_idx" ON "WikiAdjudication"("ownerId", "decidedAt");
