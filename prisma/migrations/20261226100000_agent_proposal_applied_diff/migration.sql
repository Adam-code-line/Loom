-- 提案签收时的行级 diff 快照（docs/05-对话与Agent/对话产出右栏联动方案.md §十）。
--
-- 为什么在提案上存一份：签收后文档还会继续被编辑，「当前正文 vs 提案正文」事后算出来的
-- diff 不再等于"这次改动改了什么"。所以在签收事务内用 before → after 快照一次。
-- 只对 edit_doc / link_suggestions 写；new_doc / merge 不写（它们进产出靠 sourceConversationId）。
-- 存量提案没有 before 内容，不做回填：列可空，读模型跳过。

ALTER TABLE "AgentProposal" ADD COLUMN IF NOT EXISTS "appliedDiff" TEXT;
