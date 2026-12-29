import { createHash, randomUUID } from "node:crypto";

import { jsonError, route } from "@/lib/api";
import {
  attachmentUrl,
  discardStagedAttachments,
  saveAttachment,
  validateIngestFile,
  type StagedAttachment,
} from "@/lib/documents/attachments";
import { INGEST_TITLE_MAX, IngestError, ingestInboxContent } from "@/lib/inbox/ingest";
import { ParseError, parseIngestFile, titleFromIngestFilename } from "@/lib/inbox/parsers";
import { logEvent } from "@/lib/observability";
import { requireUser } from "@/lib/session";

/**
 * POST /api/inbox/upload —— 文件入库（批 4 A5）。
 *
 * 一条动线：鉴权 → 大小校验 → 解析器注册表（`lib/inbox/parsers.ts`）转成 Markdown
 * → 唯一入库内核 `ingestInboxContent`（只建 Inbox 草稿）→ 原文附件留档。
 *
 * 三条不变量：
 *  1. **只写草稿**：与外部投递同一条内核，不发布 / 不更新 / 不转正；
 *  2. **不静默丢内容**：PDF / Word 解析失败（扫描件无文字层等）时，原文进附件、
 *     草稿写清原因并给出下载链接，事件记 `inbox.parse` degraded；
 *  3. **幂等**：同一份文件重复上传按字节 sha256 判重，不产生幽灵副本。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 幂等键：同一份文件的字节摘要（重复上传按重复处理，不产生幽灵副本）。 */
function bytesKey(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return jsonError("上传内容不是合法的表单", 400);
  }
  const file = form.get("file");
  if (!(file instanceof File)) return jsonError("缺少文件字段 file", 422);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const filename = file.name || "file";
  const idempotencyKey = `upload:${bytesKey(bytes)}`;

  let parsed;
  try {
    parsed = await parseIngestFile({ bytes, filename, mime: file.type });
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    logEvent("inbox.parse", {
      source: "upload",
      outcome: "degraded",
      reason: error.reason,
      bytes: bytes.byteLength,
    });
    if (error.reason === "too_large" || error.reason === "unsupported_type") {
      return jsonError(error.message, error.reason === "too_large" ? 413 : 415);
    }
    // 解析失败但原文可留档（PDF / Word）：原文进附件，草稿写清原因，不静默丢。
    const staged = await stageOriginal(bytes, filename);
    if (!staged) return jsonError(error.message, 422);
    try {
      const result = await ingestInboxContent(user.id, {
        content: degradedDraft(error, filename, staged),
        title: titleFromIngestFilename(filename).slice(0, INGEST_TITLE_MAX),
        sourceType: "api",
        channel: "upload",
        idempotencyKey,
        attachments: [staged],
      });
      return Response.json(
        { ...result, degraded: true, reason: error.reason },
        { status: result.duplicated ? 200 : 201 },
      );
    } catch (inner) {
      await discardStagedAttachments([staged]);
      if (inner instanceof IngestError) {
        return jsonError(inner.message, inner.failure === "too_large" ? 413 : 422);
      }
      throw inner;
    }
  }

  logEvent("inbox.parse", {
    source: "upload",
    outcome: "ok",
    format: parsed.format,
    bytes: bytes.byteLength,
    chars: parsed.markdown.length,
    ...(parsed.meta?.pages ? { pages: parsed.meta.pages } : {}),
  });

  // 二进制原文留档：解析成功也保留（溯源可下载），正文顶部给一行链接。
  const staged = await stageOriginal(bytes, filename);
  const content = staged
    ? `> 原文：${filename}（[下载 / 查看](${attachmentUrl(staged.id)})，由文件解析生成）\n\n${parsed.markdown}`
    : parsed.markdown;

  try {
    const result = await ingestInboxContent(user.id, {
      content,
      title: (parsed.title || titleFromIngestFilename(filename)).slice(0, INGEST_TITLE_MAX),
      sourceType: "api",
      channel: "upload",
      idempotencyKey,
      attachments: staged ? [staged] : [],
    });
    return Response.json({ ...result, format: parsed.format }, { status: result.duplicated ? 200 : 201 });
  } catch (error) {
    if (staged) await discardStagedAttachments([staged]);
    if (error instanceof IngestError) {
      return jsonError(error.message, error.failure === "too_large" ? 413 : 422);
    }
    throw error;
  }
});

/** 落盘原文附件；格式不在留档名单内（文本 / HTML / Markdown）返回 null。 */
async function stageOriginal(bytes: Uint8Array, filename: string): Promise<StagedAttachment | null> {
  const checked = validateIngestFile(bytes, filename);
  if (!checked.ok) return null;
  const { storageKey, sha256 } = await saveAttachment(bytes, checked.ext);
  return {
    id: randomUUID(),
    storageKey,
    originalName: filename.slice(0, 200),
    mime: checked.mime,
    size: bytes.byteLength,
    sha256,
  };
}

/** 降级草稿：只写原因与原文链接，不伪造正文。 */
function degradedDraft(error: ParseError, filename: string, staged: StagedAttachment): string {
  return [
    `> 原文已作为附件保存在这份草稿里，但服务端没能提取出正文：${error.message}`,
    `> 文件：${filename}（[下载 / 查看原文](${attachmentUrl(staged.id)})）`,
    "",
    "你可以手动把要点补在这份草稿里，再转正进知识库。",
  ].join("\n");
}
