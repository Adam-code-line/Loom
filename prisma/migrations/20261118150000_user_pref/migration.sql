-- 用户个性化定制（docs/块个性化定制方案.md §12.5）：
--   UserPref——通用用户偏好表，scope 区分 "appearance"（主题）与
--   "block:<kind>"（块偏好），json 存偏好体，version 供乐观锁/导入导出。
--
-- 纪律与此前相同：手写纯增量 + db execute 应用 + migrate resolve 登记；
-- 不 migrate dev（shadow 重放失败）、不 db push（会删 pgvector 列）。
-- 全部是新表，不碰任何既有列。

CREATE TABLE IF NOT EXISTS "UserPref" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "json" TEXT NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserPref_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "UserPref_userId_scope_key"
    ON "UserPref"("userId", "scope");
