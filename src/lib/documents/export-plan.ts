import { parseStringArray } from "@/lib/db-mappers";
import { docTagList } from "@/lib/documents/taxonomy";
import { folderPath, type FolderRow } from "@/lib/documents/folders";
import { isIndexSnapshotDoc } from "@/lib/wiki/index-tree";

/**
 * 全量导出（第二大脑能力补全方案 F4）的**纯函数层**。
 *
 * 回答「导出包里每个文件叫什么、放在哪、manifest 记什么」，零 IO：
 * 取数与读附件文件在 `/api/documents/export` 路由，zip 打包也在那里。
 *
 * 口径（2026-12-20 拍板）：
 *   - 目录按 **Folder 收纳树**组织（文件系统语义）；Wiki 索引归属不进目录，
 *     由 manifest 保留元数据。无文件夹的文档落包根；
 *   - 他人的可见文档（scope=visible 时）统一落 `共享文档/`——Folder 树是
 *     本人的整理视图，不替别人重建目录；
 *   - **含草稿**（manifest 标 inbox）、**排除索引快照**（纯派生物，可再生）；
 *   - `.md` 正文**逐字原样**（content 是唯一事实源，与单文档导出同一铁律）；
 *   - 附件放 `attachments/<storageKey>`，manifest 记 URL→文件映射，不改写正文；
 *   - manifest.json 只是元数据清单：现有导入管线不认它，重导入走 .md
 *     （标题从文件名恢复，tags 不恢复）——不做往返承诺。
 */

/** 文件名里不能出现路径分隔符与 Windows 保留字符（单文档导出同源，B5 抽到这里）。 */
export function safeExportName(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned || "document").slice(0, 80);
}

/** 他人可见文档的兜底目录。 */
export const SHARED_EXPORT_DIR = "共享文档";

/** 附件在包内的目录（文件名 = storageKey，UUID+扩展名，天然路径安全）。 */
export const ATTACHMENT_EXPORT_DIR = "attachments";

export type ExportScope = "mine" | "visible";

/** 导出取数的文档行（路由 select 后转成毫秒时间戳喂进来）。 */
export interface ExportDocRow {
  id: string;
  title: string;
  content: string;
  folderId: string | null;
  inbox: boolean;
  docKind: string;
  tags: string;
  sourceDocIds: string;
  summary: string;
  sourceType: string | null;
  sourceUrl: string | null;
  ownerId: string;
  createdAt: number;
  updatedAt: number;
}

export interface ExportAttachmentRow {
  id: string;
  storageKey: string;
  originalName: string;
  mime: string;
  size: number;
  documentId: string | null;
}

export interface ExportPlanInput {
  viewerId: string;
  scope: ExportScope;
  docs: ExportDocRow[];
  folders: FolderRow[];
  attachments: ExportAttachmentRow[];
  exportedAt: number;
}

export interface ExportFileEntry {
  path: string;
  docId: string;
  /** 逐字原样的 content，打包时不得再加工。 */
  content: string;
}

export interface ExportAttachmentEntry {
  path: string;
  storageKey: string;
  attachmentId: string;
}

export interface ExportManifestDoc {
  id: string;
  title: string;
  path: string;
  docKind: string;
  inbox: boolean;
  tags: string[];
  sourceDocIds: string[];
  folderPath: string[];
  ownerId: string;
  summary: string;
  sourceType: string | null;
  sourceUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExportManifestAttachment {
  id: string;
  path: string;
  storageKey: string;
  originalName: string;
  mime: string;
  size: number;
  documentId: string | null;
  /** 正文里引用的站内 URL（离线看图按它对映射）。 */
  url: string;
}

export interface ExportManifest {
  generator: "loom";
  version: 1;
  exportedAt: string;
  scope: ExportScope;
  documents: ExportManifestDoc[];
  attachments: ExportManifestAttachment[];
  /** 磁盘上缺失的附件（路由读文件失败时补记；包里没有对应文件）。 */
  missingAttachments: Array<{ id: string; storageKey: string; documentId: string | null }>;
}

export interface ExportPlan {
  files: ExportFileEntry[];
  attachments: ExportAttachmentEntry[];
  manifest: ExportManifest;
}

/** 同目录重名消歧：`标题.md` → `标题 2.md` → `标题 3.md`（大小写不敏感，Windows 友好）。 */
function uniquePath(dir: string, stem: string, used: Set<string>): string {
  const base = dir ? `${dir}/${stem}` : stem;
  let path = `${base}.md`;
  let n = 2;
  while (used.has(path.toLowerCase())) {
    path = `${base} ${n}.md`;
    n += 1;
  }
  used.add(path.toLowerCase());
  return path;
}

export function buildExportPlan(input: ExportPlanInput): ExportPlan {
  const used = new Set<string>();
  const files: ExportFileEntry[] = [];
  const manifestDocs: ExportManifestDoc[] = [];

  // 快照是树的输出不是资产；其余（含草稿）全量带走。
  const docs = input.docs.filter((doc) => !isIndexSnapshotDoc(doc));

  for (const doc of docs) {
    const own = doc.ownerId === input.viewerId;
    const chain = own && doc.folderId ? folderPath(input.folders, doc.folderId) : [];
    const dir = own
      ? chain.map((folder) => safeExportName(folder.name)).join("/")
      : SHARED_EXPORT_DIR;
    const path = uniquePath(dir, safeExportName(doc.title), used);
    files.push({ path, docId: doc.id, content: doc.content });
    manifestDocs.push({
      id: doc.id,
      title: doc.title,
      path,
      docKind: doc.docKind,
      inbox: doc.inbox,
      tags: docTagList(doc.tags),
      sourceDocIds: parseStringArray(doc.sourceDocIds),
      folderPath: chain.map((folder) => folder.name),
      ownerId: doc.ownerId,
      summary: doc.summary,
      sourceType: doc.sourceType,
      sourceUrl: doc.sourceUrl,
      createdAt: new Date(doc.createdAt).toISOString(),
      updatedAt: new Date(doc.updatedAt).toISOString(),
    });
  }

  // 只带导出文档引用到的附件；孤立附件（documentId=null）不属于任何稿子，不带。
  const exportedIds = new Set(files.map((file) => file.docId));
  const attachments: ExportAttachmentEntry[] = [];
  const manifestAttachments: ExportManifestAttachment[] = [];
  for (const att of input.attachments) {
    if (!att.documentId || !exportedIds.has(att.documentId)) continue;
    const path = `${ATTACHMENT_EXPORT_DIR}/${att.storageKey}`;
    attachments.push({ path, storageKey: att.storageKey, attachmentId: att.id });
    manifestAttachments.push({
      id: att.id,
      path,
      storageKey: att.storageKey,
      originalName: att.originalName,
      mime: att.mime,
      size: att.size,
      documentId: att.documentId,
      url: `/api/attachments/${att.id}`,
    });
  }

  return {
    files,
    attachments,
    manifest: {
      generator: "loom",
      version: 1,
      exportedAt: new Date(input.exportedAt).toISOString(),
      scope: input.scope,
      documents: manifestDocs,
      attachments: manifestAttachments,
      missingAttachments: [],
    },
  };
}