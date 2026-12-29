import { randomUUID, createHash } from "node:crypto";
import { mkdir, readFile, readdir, statfs, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { INGEST_FILE_MAX_BYTES } from "@/lib/limits";
import { logEvent } from "@/lib/observability";

/**
 * 文档附件（D3 图片上传管线）的校验与本地存储。
 *
 * 三个边界：
 *  1. **魔数嗅探**而不是信客户端 MIME：改扩展名/伪造 Content-Type 都能绕过
 *     白名单，只有文件头能说明它到底是什么；
 *  2. **大小/类型白名单**在读取后立刻判定，拒绝时不落半截文件；
 *  3. **存储键由服务端生成**（UUID + 嗅探出的扩展名），不用原文件名拼路径
 *     ——原文件名里的 `../` 是目录穿越入口。
 *
 * 文件落 `data/uploads/`（`.gitignore` 已忽略 data/），不走 public：
 * 公开目录会被 Next 静态直出，没法在读取时做文档权限校验。
 */

/** 单文件上限：10MB。图片粘贴/拖拽的常见上限，再大应当走对象存储。 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const MIME_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  // 文件入库（批 4 A5）：原文作为草稿附件留档，读取走同一个鉴权出口。
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
} as const;

export type AttachmentExt = keyof typeof MIME_BY_EXT;

/** 文件入库允许的原文扩展名（批 4 A5）。 */
export type IngestFileExt = Extract<AttachmentExt, "pdf" | "docx">;

export type UploadValidation =
  | { ok: true; mime: string; ext: AttachmentExt }
  | { ok: false; error: string };

/** 文件头嗅探：只认站内实际会用的四种位图。 */
export function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 8) {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (png.every((value, index) => bytes[index] === value)) return MIME_BY_EXT.png;
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return MIME_BY_EXT.jpg;
  }
  if (bytes.length >= 6) {
    const header = String.fromCharCode(...bytes.slice(0, 6));
    if (header === "GIF87a" || header === "GIF89a") return MIME_BY_EXT.gif;
  }
  if (bytes.length >= 12) {
    const riff = String.fromCharCode(...bytes.slice(0, 4));
    const webp = String.fromCharCode(...bytes.slice(8, 12));
    if (riff === "RIFF" && webp === "WEBP") return MIME_BY_EXT.webp;
  }
  return null;
}

/** 扩展名 ↔ MIME（服务端统一口径，避免同一张图两种 mime）。 */
export function extForMime(mime: string): AttachmentExt | null {
  for (const [ext, value] of Object.entries(MIME_BY_EXT) as Array<[AttachmentExt, string]>) {
    if (value === mime) return ext;
  }
  return null;
}

/** 上传前校验：大小 + 魔数。返回服务端认定的 MIME/扩展名。 */
export function validateImageUpload(bytes: Uint8Array, declaredSize?: number): UploadValidation {
  const size = declaredSize ?? bytes.byteLength;
  if (size <= 0) return { ok: false, error: "文件是空的" };
  if (size > MAX_UPLOAD_BYTES) {
    return { ok: false, error: `图片不能超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB` };
  }
  const mime = sniffImageMime(bytes);
  if (!mime) return { ok: false, error: "只支持 PNG / JPEG / GIF / WebP 图片" };
  const ext = extForMime(mime);
  if (!ext) return { ok: false, error: "不支持的图片格式" };
  return { ok: true, mime, ext };
}

/**
 * 文件入库（批 4 A5）的上传校验：扩展名 + 魔数双闸。
 * 只认 PDF / .docx；大小上限用统一的 INGEST_FILE_MAX_BYTES（最终正文字符数仍由入库内核判定）。
 */
export function validateIngestFile(
  bytes: Uint8Array,
  filename: string,
): { ok: true; mime: string; ext: IngestFileExt } | { ok: false; error: string } {
  const size = bytes.byteLength;
  if (size <= 0) return { ok: false, error: "文件是空的" };
  if (size > INGEST_FILE_MAX_BYTES) {
    return {
      ok: false,
      error: `文件不能超过 ${Math.round(INGEST_FILE_MAX_BYTES / 1024 / 1024)}MB`,
    };
  }
  const ext = /\.(pdf|docx)$/i.exec(filename.toLowerCase())?.[1] as IngestFileExt | undefined;
  if (!ext) return { ok: false, error: "只支持 PDF / Word (.docx) 文件" };
  if (ext === "pdf" && !startsWithAscii(bytes, "%PDF-")) {
    return { ok: false, error: "文件内容不是有效的 PDF" };
  }
  // docx 是 zip 容器：这里只挡"改名图片"，结构是否完整交给解析器判定。
  if (ext === "docx" && !(bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b)) {
    return { ok: false, error: "文件内容不是有效的 Word (.docx)" };
  }
  return { ok: true, mime: MIME_BY_EXT[ext], ext };
}

/** 字节流是否以给定 ASCII 前缀开头（文件头嗅探）。 */
function startsWithAscii(bytes: Uint8Array, prefix: string): boolean {
  if (bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

/** 存储键白名单：UUID + 允许的扩展名，杜绝路径穿越（读取路径前必须过它）。 */
const STORAGE_KEY_RE = /^[0-9a-f-]{36}\.(png|jpg|gif|webp|pdf|docx)$/;

export function isValidStorageKey(key: string): boolean {
  return STORAGE_KEY_RE.test(key);
}

/**
 * 附件在本机磁盘上的根目录。测试与清理脚本共用这一处。
 *
 * 部署布局（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.3）：
 * `LOOM_DATA_DIR` 指向跨 release 共享的数据目录（如 /opt/loom/shared/data），
 * 切换 release 后附件不丢；未配置时保持默认 `<cwd>/data`。
 */
export function uploadRoot(): string {
  const dataDir = process.env.LOOM_DATA_DIR?.trim();
  const base = dataDir ? path.resolve(dataDir) : path.join(process.cwd(), "data");
  return path.join(base, "uploads");
}

export function attachmentPath(storageKey: string): string {
  if (!isValidStorageKey(storageKey)) throw new Error("非法的附件存储键");
  return path.join(uploadRoot(), storageKey);
}

/**
 * 派生的缩略图目录（图片画廊按需生成的 WebP）。
 *
 * 与原件同根、随 `LOOM_DATA_DIR` 走：缩略图是可再生的派生数据，
 * 备份只需管原件。命名 `<storageKey>.<宽度>.webp`，删除按前缀清理。
 */
export function thumbRoot(): string {
  return path.join(uploadRoot(), "thumbs");
}

/** 落盘：目录不存在就建；返回存储键（也是 URL 的最后一段）与内容哈希。 */
export async function saveAttachment(
  bytes: Uint8Array,
  ext: AttachmentExt,
): Promise<{ storageKey: string; sha256: string }> {
  const storageKey = `${randomUUID()}.${ext}`;
  const root = uploadRoot();
  await mkdir(root, { recursive: true });
  await writeFile(attachmentPath(storageKey), bytes);
  // 低盘量是静默失败路径（上传开始报 EACCES / ENOSPC 之前没人知道）：顺手探一眼。
  void warnIfDiskLow();
  return { storageKey, sha256: sha256Hex(bytes) };
}

/** 内容哈希（sha256 hex）：完整性巡检与迁移比对；不做去重共享。 */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function readAttachment(storageKey: string): Promise<Buffer> {
  return readFile(attachmentPath(storageKey));
}

/**
 * 剩余可写空间低于阈值（默认 1GB，`LOOM_UPLOADS_WARN_FREE_BYTES` 可覆盖）时打一条 warn。
 *
 * 磁盘写满是"先静默、后全面失败"的路径：上传报 ENOSPC 之前用户完全无感。
 * 每次落盘顺手探一眼 `statfs`（很便宜），每小时最多一条事件，不刷日志。
 */
const DISK_WARN_INTERVAL_MS = 60 * 60 * 1000;
let lastDiskWarnAt = 0;

async function warnIfDiskLow(): Promise<void> {
  const threshold = Number(
    process.env.LOOM_UPLOADS_WARN_FREE_BYTES ?? 1024 * 1024 * 1024,
  );
  if (!Number.isFinite(threshold) || threshold <= 0) return;
  if (Date.now() - lastDiskWarnAt < DISK_WARN_INTERVAL_MS) return;
  try {
    const info = await statfs(uploadRoot());
    const free = Number(info.bavail) * Number(info.bsize);
    if (free < threshold) {
      lastDiskWarnAt = Date.now();
      logEvent(
        "storage.warn",
        {
          freeMb: Math.round(free / 1024 / 1024),
          thresholdMb: Math.round(threshold / 1024 / 1024),
        },
        "warn",
      );
    }
  } catch {
    // statfs 不可用（旧内核 / 特殊文件系统）：不阻断上传。
  }
}

/** 数据库写入失败时回滚已落盘的文件（避免半截状态）；返回是否实际删除了文件。 */
export async function removeAttachment(storageKey: string): Promise<boolean> {
  // 派生缩略图随原件一起清：只删原件会留下永久泄漏的 WebP。
  await removeThumbnails(storageKey);
  try {
    await unlink(attachmentPath(storageKey));
    return true;
  } catch {
    // 文件本来就不在：幂等清理，不抛。
    return false;
  }
}

/** 删掉某个存储键的全部缩略图档位（目录不存在 = 没生成过，正常路径）。 */
async function removeThumbnails(storageKey: string): Promise<void> {
  try {
    const dir = thumbRoot();
    const prefix = `${storageKey}.`;
    const files = await readdir(dir);
    await Promise.all(
      files
        .filter((file) => file.startsWith(prefix))
        .map((file) => unlink(path.join(dir, file)).catch(() => undefined)),
    );
  } catch {
    // 清派生数据失败不阻断主流程（原件删除结果照常返回）。
  }
}

/** 对外 URL（相对路径，markdown 里存的也是它）。 */
export function attachmentUrl(id: string): string {
  return `/api/attachments/${id}`;
}

/**
 * 剪藏图片本地化的暂存附件：文件已落盘、记录尚未写库（先拿 id 写正文，
 * 再与文档在同事务里建附件行；失败时按 storageKey 清理文件）。
 */
export interface StagedAttachment {
  id: string;
  storageKey: string;
  originalName: string;
  mime: string;
  size: number;
  /** 内容哈希（sha256 hex）：随附件行一起落库，供巡检比对。 */
  sha256?: string;
  /** 像素宽高（图片才有；取不到时为空，图片画廊按默认比例占位）。 */
  width?: number | null;
  height?: number | null;
}

/** 丢弃暂存附件文件（建稿失败 / 并发重复 / 字样超限回滚时调用）。 */
export async function discardStagedAttachments(
  attachments: readonly StagedAttachment[],
): Promise<void> {
  await Promise.all(attachments.map((attachment) => removeAttachment(attachment.storageKey)));
}
