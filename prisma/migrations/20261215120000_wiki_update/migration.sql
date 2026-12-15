-- 知识回流更新日志（docs/00-总览与理念/第二大脑能力补全方案.md F1）。
--
-- 三层更新流（索引 / 主题页 / 文档）的要点日志：detail 只存章节名、来源 id、
-- 渠道等结构信息，不存正文。documentId 故意不设外键：文档删除后仍保留历史线索，
-- 读模型按缺失降级（不链接、标「已删除」）。
CREATE TABLE "WikiUpdate" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '{}',
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WikiUpdate_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "WikiUpdate_ownerId_createdAt_idx" ON "WikiUpdate"("ownerId", "createdAt");
CREATE INDEX "WikiUpdate_documentId_createdAt_idx" ON "WikiUpdate"("documentId", "createdAt");
CREATE INDEX "WikiUpdate_ownerId_documentId_kind_createdAt_idx" ON "WikiUpdate"("ownerId", "documentId", "kind", "createdAt");
