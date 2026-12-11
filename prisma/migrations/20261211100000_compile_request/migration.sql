-- 自动编译请求（主题页编译一致性方案 §6.3 第二步）：DB 队列。
--
-- 只存"该不该在什么时候建一条 wiki_compile"，派发后置 dispatched 就退场；
-- AgentTask 仍是任务事实源，避免两套任务状态漂移。
CREATE TABLE "CompileRequest" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "docIds" TEXT NOT NULL DEFAULT '[]',
    "fingerprint" TEXT NOT NULL DEFAULT '',
    "notBefore" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompileRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CompileRequest_status_notBefore_idx" ON "CompileRequest"("status", "notBefore");
CREATE INDEX "CompileRequest_ownerId_status_idx" ON "CompileRequest"("ownerId", "status");

-- 同一 owner + 标签只允许一条 queued：事件合并 / 防抖 / 幂等都靠这个部分唯一索引。
-- Prisma schema 表达不了部分索引，口径见 src/lib/agent/compile-queue.ts。
CREATE UNIQUE INDEX "CompileRequest_owner_tag_queued_key"
  ON "CompileRequest" ("ownerId", "tag")
  WHERE status = 'queued';

ALTER TABLE "CompileRequest" ADD CONSTRAINT "CompileRequest_ownerId_fkey"
  FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
