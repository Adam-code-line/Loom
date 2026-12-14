-- 自动并入追溯（docs/06-工程与基础设施/主流程一致性审查与修复方案.md M11）。
--
-- `sourceDocIds` 是主题页来源声明的唯一事实源；其中由「标签唯一命中」自动补入的 id
-- 同时记到本列，供主题页标「自动并入」并支持撤销（撤销 = 两列同步移除）。
-- 人工编译 / 提案签收写入的来源不进本列，因此不可从这里撤销。
-- 纯增列，默认空数组，不影响既有行。
ALTER TABLE "Document" ADD COLUMN "autoSourceDocIds" TEXT NOT NULL DEFAULT '[]';
