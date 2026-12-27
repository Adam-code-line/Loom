-- 图片画廊 P2：AI 图片描述与治理。
-- caption：一句话描述（AI 生成或人工编辑），进画廊搜索与卡片 / 详情；
-- captionEdited：人工编辑过 → 不再自动生成（改过即冻结，同标签治理口径）；
-- captionRejected：人工拒绝 → 清空并不再生成（拒绝名单）。
ALTER TABLE "DocumentAttachment" ADD COLUMN "caption" TEXT;
ALTER TABLE "DocumentAttachment" ADD COLUMN "captionRejected" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "DocumentAttachment" ADD COLUMN "captionEdited" BOOLEAN NOT NULL DEFAULT false;
