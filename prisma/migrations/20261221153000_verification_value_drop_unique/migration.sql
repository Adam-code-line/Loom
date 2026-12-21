-- 修复：Verification.value 存的不是唯一令牌，而是载荷 JSON
-- （{"type":"magic-link","email":...}）——同一邮箱重复请求魔法链接会得到相同 value，
-- 旧唯一索引让第二次请求直接 500（P2002 unique constraint failed on (value)）。
-- 对齐 better-auth 语义：value 不做唯一键，identifier（magic-link:<token>）已有普通索引。
DROP INDEX "Verification_value_key";
