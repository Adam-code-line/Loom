-- 订阅源（批 6 A6）：RSS / Atom 增量同步只写 Inbox 草稿。
-- 增量去重不建条目表：条目走 ingestInboxContent 的 externalId（sourceUrl）幂等键。
CREATE TABLE "InboxSubscription" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastFetchedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxSubscription_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "InboxSubscription_ownerId_enabled_idx" ON "InboxSubscription"("ownerId", "enabled");

CREATE UNIQUE INDEX "InboxSubscription_ownerId_url_key" ON "InboxSubscription"("ownerId", "url");

ALTER TABLE "InboxSubscription" ADD CONSTRAINT "InboxSubscription_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
