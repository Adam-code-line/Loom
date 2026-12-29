/**
 * 附件巡检的纯判定（图片存储与加载策略方案 §3.6 / P2）。
 *
 * 盘与表双向比对，五类结果分开计数（`attachment.audit` 事件同口径）：
 *   - 无主文件：盘上有、表里没有（超过宽限期才允许删，给暂存态留窗口）；
 *   - 文件缺失：表里有、盘上没有（路由已回 404「附件文件已丢失」，这里只报告）；
 *   - 大小不符 / 哈希不符：文件可能被手工替换或截断（只报告，不自动改）；
 *   - 缺尺寸：图片行没有宽高（提示跑 `db:backfill-attachment-meta`）。
 *
 * 不在这里做 IO：脚本负责读盘、算哈希、打印与删除，便于直接单测。
 */

export interface AuditRow {
  id: string;
  storageKey: string;
  size: number;
  sha256: string | null;
  mime: string;
  width: number | null;
  height: number | null;
  frozenAt: Date | null;
}

export interface AuditFile {
  storageKey: string;
  bytes: number;
  mtimeMs: number;
  /** 由脚本按需计算（只在行上有 sha256 时才需要）。 */
  sha256?: string;
}

export interface AuditOptions {
  /** 当前时间（毫秒）。 */
  now: number;
  /** 无主文件的删除宽限期（暂存态：文件已落盘、行还没建）。 */
  orphanGraceMs: number;
  /**
   * 受保护的文件键（P3 分享冻结）。即便某文件被判成无主，
   * 只要它的 storageKey 在保护集里也永不进 `deletable`。
   */
  protectedKeys?: ReadonlySet<string>;
}

export interface OrphanFile {
  storageKey: string;
  bytes: number;
  mtimeMs: number;
}

export interface AuditReport {
  orphans: OrphanFile[];
  missing: Array<{ attachmentId: string; storageKey: string }>;
  sizeMismatch: Array<{ attachmentId: string; storageKey: string; db: number; disk: number }>;
  hashMismatch: Array<{ attachmentId: string; storageKey: string }>;
  metaMissing: Array<{ attachmentId: string; mime: string }>;
  /** 无主且已过宽限期（`--apply` 时删这批）。 */
  deletable: OrphanFile[];
}

export function auditAttachments(
  rows: readonly AuditRow[],
  files: readonly AuditFile[],
  options: AuditOptions,
): AuditReport {
  const rowByKey = new Map(rows.map((row) => [row.storageKey, row]));
  const fileByKey = new Map(files.map((file) => [file.storageKey, file]));

  const orphans: OrphanFile[] = [];
  for (const file of files) {
    if (rowByKey.has(file.storageKey)) continue;
    orphans.push({ storageKey: file.storageKey, bytes: file.bytes, mtimeMs: file.mtimeMs });
  }

  const missing: AuditReport["missing"] = [];
  const sizeMismatch: AuditReport["sizeMismatch"] = [];
  const hashMismatch: AuditReport["hashMismatch"] = [];
  const metaMissing: AuditReport["metaMissing"] = [];

  for (const row of rows) {
    if (row.mime.startsWith("image/") && (row.width === null || row.height === null)) {
      metaMissing.push({ attachmentId: row.id, mime: row.mime });
    }
    const file = fileByKey.get(row.storageKey);
    if (!file) {
      missing.push({ attachmentId: row.id, storageKey: row.storageKey });
      continue;
    }
    if (file.bytes !== row.size) {
      sizeMismatch.push({
        attachmentId: row.id,
        storageKey: row.storageKey,
        db: row.size,
        disk: file.bytes,
      });
    }
    if (row.sha256 && file.sha256 && file.sha256 !== row.sha256) {
      hashMismatch.push({ attachmentId: row.id, storageKey: row.storageKey });
    }
  }

  // 冻结的文件（分享过的）即便无主也不删：先保住"分享出去的东西"，
  // 宽限期再兜住"文件先、行后"的暂存态。
  const protectedKeys = options.protectedKeys ?? new Set<string>();
  const deletable = orphans.filter(
    (file) =>
      !protectedKeys.has(file.storageKey) &&
      options.now - file.mtimeMs >= options.orphanGraceMs,
  );

  return { orphans, missing, sizeMismatch, hashMismatch, metaMissing, deletable };
}
