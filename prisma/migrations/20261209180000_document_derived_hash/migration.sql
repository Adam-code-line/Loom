-- AlterTable：索引页自动维护的「人改冻结」判据（Wiki 能力补强 P1-1）。
-- derivedHash = 上次自动生成时写入的 content 哈希；内容与它不一致 = 人工改过，
-- 自动维护停止覆盖（与 semanticsHash 的判据同一思路）。
ALTER TABLE "Document" ADD COLUMN "derivedHash" TEXT NOT NULL DEFAULT '';
