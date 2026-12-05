-- 评论已读游标（C2）：每人每文档一行，"未读 = 该时刻之后别人发的评论"。
CREATE TABLE "DocumentReadState" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentReadState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DocumentReadState_documentId_userId_key" ON "DocumentReadState"("documentId", "userId");
CREATE INDEX "DocumentReadState_userId_idx" ON "DocumentReadState"("userId");

ALTER TABLE "DocumentReadState" ADD CONSTRAINT "DocumentReadState_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DocumentReadState" ADD CONSTRAINT "DocumentReadState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
