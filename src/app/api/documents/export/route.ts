import { Zip, ZipDeflate, strToU8 } from "fflate";

import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { readAttachment } from "@/lib/documents/attachments";
import {
  buildExportPlan,
  type ExportManifest,
  type ExportScope,
} from "@/lib/documents/export-plan";
import { logEvent } from "@/lib/observability";
import { requireUser } from "@/lib/session";

/**
 * GET /api/documents/export?scope=mine|visible — 全量导出（F4）。
 *
 * 单文档导出（/[id]/export）的批量版：`.md` 逐字原样下发 content，
 * 目录按 Folder 收纳树，附件与 manifest.json 一并进 zip。只读、零 AI。
 *
 * 导出是「全集」场景：**不 take**（§7.2-17 的反向要求——截断的备份不是备份）。
 * 个人库规模下附件整体读入内存再流式打 zip；库大到附件以 GB 计时再改逐文件流式。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const startedAt = Date.now();
  const rawScope = new URL(req.url).searchParams.get("scope") ?? "mine";
  if (rawScope !== "mine" && rawScope !== "visible") {
    return jsonError("scope 只支持 mine / visible", 400);
  }
  const scope: ExportScope = rawScope;

  const where =
    scope === "mine"
      ? { ownerId: user.id }
      : docVisibleWhere(await loadVisibility(user.id));

  const docRows = await prisma.document.findMany({
    where,
    select: {
      id: true,
      title: true,
      content: true,
      folderId: true,
      inbox: true,
      docKind: true,
      tags: true,
      sourceDocIds: true,
      summary: true,
      sourceType: true,
      sourceUrl: true,
      ownerId: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: "asc" },
  });
  const folders = await prisma.folder.findMany({
    where: { ownerId: user.id },
    select: { id: true, name: true, parentId: true, order: true },
  });
  const attachmentRows =
    docRows.length > 0
      ? await prisma.documentAttachment.findMany({
          where: { documentId: { in: docRows.map((row) => row.id) } },
          select: {
            id: true,
            storageKey: true,
            originalName: true,
            mime: true,
            size: true,
            documentId: true,
          },
        })
      : [];

  const plan = buildExportPlan({
    viewerId: user.id,
    scope,
    docs: docRows.map((row) => ({
      ...row,
      createdAt: row.createdAt.getTime(),
      updatedAt: row.updatedAt.getTime(),
    })),
    folders,
    attachments: attachmentRows,
    exportedAt: startedAt,
  });

  // 附件读盘：缺失不挡导出（正文里的引用仍在），manifest 诚实标注 + 留痕。
  const attachmentBytes: Array<{ path: string; bytes: Uint8Array }> = [];
  const manifest: ExportManifest = plan.manifest;
  for (const entry of plan.attachments) {
    try {
      attachmentBytes.push({ path: entry.path, bytes: await readAttachment(entry.storageKey) });
    } catch {
      const row = attachmentRows.find((att) => att.id === entry.attachmentId);
      manifest.missingAttachments.push({
        id: entry.attachmentId,
        storageKey: entry.storageKey,
        documentId: row?.documentId ?? null,
      });
      logEvent(
        "docs.export.attachment_missing",
        { attachmentId: entry.attachmentId, scope },
        "warn",
      );
    }
  }
  manifest.attachments = manifest.attachments.filter(
    (att) => !manifest.missingAttachments.some((missing) => missing.id === att.id),
  );

  const filename = `loom-export-${new Date(startedAt).toISOString().slice(0, 10)}.zip`;
  let bytes = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const zip = new Zip((err, chunk, final) => {
        if (err) {
          controller.error(err);
          return;
        }
        bytes += chunk.length;
        controller.enqueue(chunk);
        if (final) {
          logEvent("docs.export", {
            scope,
            docs: plan.files.length,
            attachments: attachmentBytes.length,
            missing: manifest.missingAttachments.length,
            bytes,
            durationMs: Date.now() - startedAt,
          });
          controller.close();
        }
      });
      for (const file of plan.files) {
        const entry = new ZipDeflate(file.path, { level: 6 });
        zip.add(entry);
        entry.push(strToU8(file.content), true);
      }
      const manifestEntry = new ZipDeflate("manifest.json", { level: 6 });
      zip.add(manifestEntry);
      manifestEntry.push(strToU8(JSON.stringify(manifest, null, 2)), true);
      for (const att of attachmentBytes) {
        // 位图本身已压缩，再 deflate 只费 CPU。
        const entry = new ZipDeflate(att.path, { level: 0 });
        zip.add(entry);
        entry.push(att.bytes, true);
      }
      zip.end();
    },
    cancel() {
      logEvent("docs.export", { scope, outcome: "aborted", bytes }, "warn");
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
});