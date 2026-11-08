-- P1 上线准备：Better Auth 四表 + 数据归属（docs/上线前准备方案.md §1）
--
-- 这份 SQL 由 `prisma migrate diff` 生成后手工调整：diff 直接
-- `ADD COLUMN ownerId TEXT NOT NULL` 在存量非空表上会失败，
-- 所以拆成"加可空列 → 建 User → 回填 legacy_owner → 收紧 NOT NULL"四步。
-- 单用户时期的存量数据全部归属 legacy_owner（本地库，只有自己的测试数据）。

-- DropIndex（ModelConfig 唯一约束升级为三元组，见文件尾）
DROP INDEX "ModelConfig_providerId_modelId_key";

-- AlterTable：先加可空列（存量行稍后回填）
ALTER TABLE "Artifact" ADD COLUMN     "ownerId" TEXT;
ALTER TABLE "Conversation" ADD COLUMN "ownerId" TEXT;
ALTER TABLE "Document" ADD COLUMN     "ownerId" TEXT;
ALTER TABLE "Folder" ADD COLUMN       "ownerId" TEXT;
ALTER TABLE "ModelConfig" ADD COLUMN  "ownerId" TEXT;

-- CreateTable: User
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Session
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "token" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId" TEXT NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Account
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "scope" TEXT,
    "password" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Verification
CREATE TABLE "Verification" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Verification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: auth 四表
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX "Session_token_key" ON "Session"("token");
CREATE INDEX "Session_userId_idx" ON "Session"("userId");
CREATE INDEX "Account_userId_idx" ON "Account"("userId");
CREATE UNIQUE INDEX "Verification_value_key" ON "Verification"("value");
CREATE INDEX "Verification_identifier_idx" ON "Verification"("identifier");

-- 回填：存量数据归属 legacy_owner（本地单用户时期的产物）
INSERT INTO "User" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
VALUES ('legacy_owner', 'Legacy Owner', 'legacy@loom.local', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("email") DO NOTHING;

UPDATE "Artifact" SET "ownerId" = 'legacy_owner' WHERE "ownerId" IS NULL;
UPDATE "Conversation" SET "ownerId" = 'legacy_owner' WHERE "ownerId" IS NULL;
UPDATE "Document" SET "ownerId" = 'legacy_owner' WHERE "ownerId" IS NULL;
UPDATE "Folder" SET "ownerId" = 'legacy_owner' WHERE "ownerId" IS NULL;
UPDATE "ModelConfig" SET "ownerId" = 'legacy_owner' WHERE "ownerId" IS NULL;

-- 收紧 NOT NULL（回填完成后）
ALTER TABLE "Artifact" ALTER COLUMN     "ownerId" SET NOT NULL;
ALTER TABLE "Conversation" ALTER COLUMN "ownerId" SET NOT NULL;
ALTER TABLE "Document" ALTER COLUMN     "ownerId" SET NOT NULL;
ALTER TABLE "Folder" ALTER COLUMN       "ownerId" SET NOT NULL;
ALTER TABLE "ModelConfig" ALTER COLUMN  "ownerId" SET NOT NULL;

-- CreateIndex: 归属查询路径（列表都按 owner 过滤后按 updatedAt 排序）
CREATE INDEX "Artifact_ownerId_updatedAt_idx" ON "Artifact"("ownerId", "updatedAt");
CREATE INDEX "Conversation_ownerId_updatedAt_idx" ON "Conversation"("ownerId", "updatedAt");
CREATE INDEX "Document_ownerId_updatedAt_idx" ON "Document"("ownerId", "updatedAt");
CREATE UNIQUE INDEX "ModelConfig_providerId_modelId_ownerId_key" ON "ModelConfig"("providerId", "modelId", "ownerId");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelConfig" ADD CONSTRAINT "ModelConfig_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Folder" ADD CONSTRAINT "Folder_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
