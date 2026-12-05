-- D3 图片上传管线：附件元数据表。
-- 文件本体在 data/uploads/（不入库、不进 public），这张表负责权限与清理。

CREATE TABLE "DocumentAttachment" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "documentId" TEXT,
    "storageKey" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentAttachment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DocumentAttachment_storageKey_key" ON "DocumentAttachment"("storageKey");
CREATE INDEX "DocumentAttachment_ownerId_createdAt_idx" ON "DocumentAttachment"("ownerId", "createdAt");
CREATE INDEX "DocumentAttachment_documentId_idx" ON "DocumentAttachment"("documentId");

ALTER TABLE "DocumentAttachment"
    ADD CONSTRAINT "DocumentAttachment_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DocumentAttachment"
    ADD CONSTRAINT "DocumentAttachment_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
