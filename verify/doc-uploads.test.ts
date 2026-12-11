import { readFileSync } from "node:fs";

import {
  MAX_UPLOAD_BYTES,
  isValidStorageKey,
  sniffImageMime,
  validateImageUpload,
} from "@/lib/documents/attachments";

import { check } from "./_harness";

/**
 * D3 图片上传管线（docs/03-文档系统与协作/文档功能体验与扩展方案.md）。
 *
 * 这里锁的是"服务端凭什么信任这个文件"：魔数嗅探、大小上限、存储键白名单。
 * HTTP 路由的权限口径用源码契约锁（与既有评论/共享测试同一做法）。
 */

const bytes = (...values: number[]) => new Uint8Array(values);

const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0);
const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0);
const GIF = new Uint8Array([...Buffer.from("GIF89a"), 0, 0]);
const WEBP = new Uint8Array([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP")]);

check("PNG 魔数识别", sniffImageMime(PNG) === "image/png");
check("JPEG 魔数识别", sniffImageMime(JPEG) === "image/jpeg");
check("GIF 魔数识别", sniffImageMime(GIF) === "image/gif");
check("WebP 魔数识别", sniffImageMime(WEBP) === "image/webp");
check("伪造的文本文件不认", sniffImageMime(new TextEncoder().encode("not an image")) === null);

check("空文件被拒", validateImageUpload(new Uint8Array()).ok === false);
check(
  "超过上限被拒（声明大小即可，不必真造 10MB）",
  validateImageUpload(PNG, MAX_UPLOAD_BYTES + 1).ok === false,
);
check("非图片被拒（不落半截文件）", validateImageUpload(new TextEncoder().encode("hello")).ok === false);
check("合法 PNG 返回服务端认定的 mime/ext", (() => {
  const result = validateImageUpload(PNG);
  return result.ok && result.mime === "image/png" && result.ext === "png";
})());
check("上传大小上限是 10MB", MAX_UPLOAD_BYTES === 10 * 1024 * 1024);

check("存储键白名单只认 UUID + 四种扩展名", isValidStorageKey("3f2c1a10-1111-2222-3333-444455556666.png"));
check("存储键拒绝目录穿越", isValidStorageKey("../secret.png") === false);
check("存储键拒绝其它扩展名", isValidStorageKey("3f2c1a10-1111-2222-3333-444455556666.svg") === false);

const uploadSrc = readFileSync("src/app/api/uploads/route.ts", "utf8");
check("上传必须登录", uploadSrc.includes("await requireUser(req)"));
check("带 docId 时按 edit 档过闸（不能往别人文档塞附件）", uploadSrc.includes('docVisibleWhere(vis, "edit")'));
check("落盘前先做魔数/大小校验", uploadSrc.includes("validateImageUpload") && uploadSrc.includes("saveAttachment"));
check("数据库写失败回滚已落盘文件", uploadSrc.includes("removeAttachment(storageKey)"));

const readSrc = readFileSync("src/app/api/attachments/[id]/route.ts", "utf8");
check("读取走会话 + 文档可见性谓词", readSrc.includes("sessionUser()") && readSrc.includes("docVisibleWhere(vis)"));
check("已发布分享允许匿名读取（公开页图片能显示）", readSrc.includes("attachment.document?.shareId"));
check("无权一律 404（无权限 = 不存在）", readSrc.includes('jsonError("附件不存在", 404)'));
check("响应带 nosniff 与 private 缓存", readSrc.includes("nosniff") && readSrc.includes("private, max-age=3600"));

const syncSrc = readFileSync("src/components/docs/useBnSync.ts", "utf8");
check("BlockNote 上传回调指向 /api/uploads 并带 docId", syncSrc.includes('fetch("/api/uploads"') && syncSrc.includes('form.append("docId"'));
check("三条图片入口共用 uploadFile（粘贴/拖拽/插入走编辑器同一通路）", syncSrc.includes("uploadFile,"));

const schema = readFileSync("prisma/schema.prisma", "utf8");
check("schema 有 DocumentAttachment（owner/docId/mime/size/storageKey）", (() => {
  return (
    schema.includes("model DocumentAttachment") &&
    /model DocumentAttachment[\s\S]*?ownerId/.test(schema) &&
    /model DocumentAttachment[\s\S]*?documentId/.test(schema) &&
    /model DocumentAttachment[\s\S]*?mime/.test(schema) &&
    /model DocumentAttachment[\s\S]*?size/.test(schema) &&
    /model DocumentAttachment[\s\S]*?storageKey/.test(schema)
  );
})());

check("迁移登记附件表", (() => {
  const migration = readFileSync(
    "prisma/migrations/20261205150000_document_attachments/migration.sql",
    "utf8",
  );
  return migration.includes('CREATE TABLE "DocumentAttachment"') && migration.includes("ON DELETE SET NULL");
})());
