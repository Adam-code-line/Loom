-- Wiki 主导航树（docs/04-知识区与Wiki/Wiki统一索引树方案.md §6.1）。
--
-- 内容层与导航层分离：Document 仍是索引 / 主题 / 文档的唯一内容载体，
-- 本表只保存「索引 / 主题位于哪个索引之下、同级顺序多少」。
-- documentId 作主键，从数据库层保证一个文档最多一个主导航位置（单父）。
-- 主题来源不复制到这里：仍是 Document.sourceDocIds 的唯一事实。
CREATE TABLE "WikiIndexNode" (
    "documentId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "parentId" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "originKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WikiIndexNode_pkey" PRIMARY KEY ("documentId")
);

CREATE UNIQUE INDEX "WikiIndexNode_ownerId_originKey_key" ON "WikiIndexNode"("ownerId", "originKey");
CREATE INDEX "WikiIndexNode_ownerId_parentId_position_idx" ON "WikiIndexNode"("ownerId", "parentId", "position");

ALTER TABLE "WikiIndexNode" ADD CONSTRAINT "WikiIndexNode_documentId_fkey"
  FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WikiIndexNode" ADD CONSTRAINT "WikiIndexNode_ownerId_fkey"
  FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WikiIndexNode" ADD CONSTRAINT "WikiIndexNode_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "WikiIndexNode"("documentId") ON DELETE SET NULL ON UPDATE CASCADE;
