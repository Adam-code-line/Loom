-- 图片存储与加载策略方案 P2/P3：附件补内容哈希与分享冻结时间。
-- sha256：完整性巡检与迁移比对（不做去重共享，storageKey 仍唯一）。
-- frozenAt：发布分享时置位（P3），巡检与清理永久跳过这些文件。
-- 两列均可空，回滚只需 DROP COLUMN。

ALTER TABLE "DocumentAttachment" ADD COLUMN "sha256" TEXT;
ALTER TABLE "DocumentAttachment" ADD COLUMN "frozenAt" TIMESTAMP(3);
