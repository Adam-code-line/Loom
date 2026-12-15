import { logEvent } from "@/lib/observability";
import { createDoc, type Doc } from "@/lib/documents/types";
import { docWriteData } from "@/lib/db-mappers";
import { snapshotDocument } from "@/lib/documents/revisions";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { scheduleSemantics } from "@/lib/context/semantics";
import { prisma } from "@/lib/db";
import { recordDocumentCreated } from "@/lib/wiki/updates-record";
import type { ToolExecContext } from "@/lib/extensions/types";
import {
  parseFrontMatter,
  selectImportable,
  titleFromFilename,
  type ImportCandidate,
} from "./import-md-pure";

/**
 * Markdown 批量导入（智库可感知方案 阶段四 G）：IO 层。
 *
 * 纯函数（文件筛选 / 标题推断 / front-matter / 上传切片与常量、类型）已拆到
 * `import-md-pure.ts`——它只依赖 `@/lib/limits`，让 `"use client"` 的 WikiImport
 * 组件只 import 纯符号，不把 prisma → pg → node 内置 `dns` 拖进浏览器 bundle
 * （否则 next build 报 "Module not found: Can't resolve 'dns'"）。
 * 本文件把纯符号 re-export 出去，保持 /api/wiki/import、verify 等既有调用方的
 * 导入路径不变。
 *
 * `importMarkdownFiles` 是唯一落库入口（/api/wiki/import 调这里）：逐篇走与
 * 形态④直接写入完全相同的管线（建稿 → 版本快照 → 语义调度），规则不抄两份；
 * 导入不是整理，不设 sourceDocIds（undefined = 无引用记录）。单篇失败不带走
 * 整批：记 failed 继续下篇，结果里如实报数。
 */
export {
  IMPORT_BATCH_SIZE,
  IMPORT_FILE_MAX,
  IMPORT_MAX_FILES,
  chunkForUpload,
  isMarkdownFilename,
  parseFrontMatter,
  selectImportable,
  titleFromFilename,
} from "./import-md-pure";
export type { ImportCandidate, ImportReject, ImportSelection } from "./import-md-pure";

export interface ImportOutcome {
  imported: number;
  docIds: string[];
}

/**
 * IO 层：批量落库（/api/wiki/import 的执行体）。
 * 逐篇走与形态④直接写入完全相同的管线（建稿 → 版本快照 → 语义调度），
 * 规则不抄两份；导入不是整理，不设 sourceDocIds（undefined = 无引用记录）。
 * 单篇失败不带走整批：记 rejected["error"] 继续下篇，结果里如实报数。
 */
export async function importMarkdownFiles(
  files: ImportCandidate[],
  ctx: ToolExecContext,
): Promise<{ result: ImportOutcome; failed: string[] }> {
  const { accepted, rejected } = selectImportable(files);
  const docIds: string[] = [];
  const failed: string[] = [];

  for (const file of accepted) {
    const fm = parseFrontMatter(file.content);
    try {
      const doc: Doc = createDoc({
        title: (fm?.title || titleFromFilename(file.name)).slice(0, 40),
        content: (fm ? fm.body : file.content).trim(),
        inbox: false,
        tags: fm?.tags ?? [],
      });
      const row = await prisma.document.create({
        data: { ...docWriteData(doc), ownerId: ctx.ownerId },
      });
      await snapshotDocument(row.id, "导入", ctx.ownerId);
      scheduleSemantics(row.id, 0);
      await syncDocumentLinks(row.id, ctx.ownerId, doc.content); // 双链派生表重算（P3）
      await recordDocumentCreated({
        ownerId: ctx.ownerId,
        documentId: row.id,
        docKind: row.docKind,
        channel: "import",
        actorId: ctx.ownerId,
      });
      docIds.push(row.id);
    } catch {
      failed.push(file.name);
    }
  }

  logEvent("wiki.import", {
    owner: ctx.ownerId.slice(0, 8),
    requested: files.length,
    imported: docIds.length,
    rejected: rejected.length + failed.length,
    bytes: accepted.reduce((sum, f) => sum + f.content.length, 0),
  });

  return { result: { imported: docIds.length, docIds }, failed };
}
