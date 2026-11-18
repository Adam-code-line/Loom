-- 快照冻结用户块偏好（docs/块个性化定制方案.md §6，期⑤）：
--   Snapshot / DocSnapshot 各加可空 prefs 列——发布瞬间把发布者的
--   block:<kind> 偏好冻进快照，分享页访客看到的是作者的偏好而非
--   渲染器出厂默认；链接发出去后不随作者改偏好漂移。
--
-- 纪律与此前相同：手写纯增量 + db execute 应用 + migrate resolve 登记；
-- 不 migrate dev（shadow 重放失败）、不 db push（会删 pgvector 列）。
-- 只加可空列，不碰任何既有列，旧快照该列为 NULL（访客走内置默认）。

ALTER TABLE "Snapshot" ADD COLUMN IF NOT EXISTS "prefs" TEXT;
ALTER TABLE "DocSnapshot" ADD COLUMN IF NOT EXISTS "prefs" TEXT;
