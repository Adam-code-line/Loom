-- 图片画廊（P0）：附件补像素宽高。
-- 用途：瀑布流按真实比例占位（免首屏布局抖动），详情页展示尺寸。
-- 只有图片会填；PDF / docx 原文附件保持 NULL。存量回填见 scripts/backfill-attachment-meta.ts。

ALTER TABLE "DocumentAttachment" ADD COLUMN "width" INTEGER;
ALTER TABLE "DocumentAttachment" ADD COLUMN "height" INTEGER;
