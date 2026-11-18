-- organization 插件的会话字段（团队协作方案 §3.1）：启用 organization 插件后
-- better-auth 会往 Session 写 activeOrganizationId（记录"当前激活的团队"，
-- 未激活为 NULL），运行时启动校验（SCHEMA_MISMATCH）强制要求这一列存在。
--
-- 纪律与 20261118000000_p0_team_collab 相同：手写纯增量 + db execute 应用 +
-- migrate resolve 登记；不 migrate dev（shadow 重放失败）、不 db push
-- （会删 pgvector 列）。纯 ADD COLUMN，不碰任何既有列。
ALTER TABLE "Session" ADD COLUMN IF NOT EXISTS "activeOrganizationId" TEXT;
