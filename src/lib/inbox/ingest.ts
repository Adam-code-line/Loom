import { docWriteData } from "@/lib/db-mappers";
import { prisma } from "@/lib/db";
import { snapshotDocument } from "@/lib/documents/revisions";
import { discardStagedAttachments, type StagedAttachment } from "@/lib/documents/attachments";
import { createDoc } from "@/lib/documents/types";
import { logEvent } from "@/lib/observability";
import { clipExternalId, normalizeClipUrl } from "@/lib/wiki/clip";
import { contentHash } from "@/lib/wiki/content-hash";
import type { ClipImageStats } from "@/lib/wiki/clip-images";
import { IMPORT_FILE_MAX } from "@/lib/wiki/import-md";
import { TITLE_MAX_CHARS } from "@/lib/limits";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { recordDocumentCreated } from "@/lib/wiki/updates-record";

import { titleFromContent } from "./text";

export { titleFromContent } from "./text";

/**
 * 外部内容入库内核（docs/05-对话与Agent/外部内容投递入口方案.md §3.1）。
 *
 * REST / 浏览器扩展 / 快捷指令 / MCP / 邮件全部收敛到这一处：
 * 校验 → 幂等 → 建 Inbox 草稿 → 版本快照 → 双链重算 → 审计。
 *
 * 三条不变量：
 *   1. **只能新建 Inbox 草稿**：不发布、不更新、不删除、不转正；
 *   2. **幂等键统一**：有 sourceUrl 时用 `clipExternalId(normalizeClipUrl(url))`，
 *      与网页剪藏共用同一键，同 URL 从任何入口进来都只生成一份；
 *   3. **审计不落内容**：只记来源、结果、docId 与字符数。
 */

/** 入库来源（sourceType 列）；`api` 是通用投递，`clip` 是服务端抓取，`email` 留给 IMAP worker，`rss` 是订阅同步。 */
export type IngestSource = "api" | "clip" | "email" | "mcp" | "rss";

export interface IngestInput {
  /** Markdown 或纯文本正文（必填）。 */
  content: string;
  /** 标题；缺省取正文首行。 */
  title?: string;
  /** 来源 URL：参与幂等与出处。 */
  sourceUrl?: string;
  /** 落库的来源类型。 */
  sourceType: IngestSource;
  /**
   * 显式幂等键（邮件 Message-ID、扩展的选中文字这类由适配器自己算的场景）。
   * 优先级：externalId > idempotencyKey > sourceUrl。
   */
  externalId?: string;
  /** 客户端幂等键（无 URL 或需要与 URL 去重隔离时使用）。 */
  idempotencyKey?: string;
  tags?: string[];
  /** 审计里的细粒度来源（api / shortcut / extension / email），缺省用 sourceType。 */
  channel?: string;
  /** 抓取时间；缺省取当前时间。 */
  fetchedAt?: number;
  /** 剪藏图片本地化暂存附件（与文档同事务落库；失败/重复时由本内核清理已落盘文件）。 */
  attachments?: StagedAttachment[];
  /** 图片本地化聚合计数，只进观测事件（只记数字）。 */
  imageStats?: ClipImageStats;
}

export interface IngestResult {
  docId: string;
  title: string;
  duplicated: boolean;
}

export type IngestFailure = "empty" | "too_large";

/** 校验失败（调用方据此映射 422 / 413，不用猜错误文本）。 */
export class IngestError extends Error {
  constructor(
    readonly failure: IngestFailure,
    message: string,
  ) {
    super(message);
    this.name = "IngestError";
  }
}

export const INGEST_TITLE_MAX = TITLE_MAX_CHARS;
export const INGEST_TAG_MAX = 40;
export const INGEST_TAG_COUNT_MAX = 10;
export const INGEST_IDEMPOTENCY_KEY_MAX = 200;
export const INGEST_SOURCE_URL_MAX = 2000;

/**
 * 幂等键：显式 key > 客户端 idempotencyKey > 规范化 URL。
 *
 * 为什么 idempotencyKey 在 URL 之前：`sourceUrl` 有两个用途——出处与去重。
 * 选中文字这类"正文来自某页、但不是该页"的输入会同时带 URL 和 key，
 * 若 URL 优先，就会把整页的幂等键占掉，之后保存整页被误判为重复。
 * 显式 key 是调用方更强的意图声明，应当赢；只有在没给 key 时才退回 URL
 * （MCP / 脚本的常规正文投递仍与剪藏共用同一 URL 键）。
 */
export function ingestExternalId(input: {
  sourceUrl?: string;
  externalId?: string;
  idempotencyKey?: string;
}): string | undefined {
  const explicit = input.externalId?.trim();
  if (explicit) return explicit;
  const key = input.idempotencyKey?.trim();
  if (key) return contentHash(`api:${key}`);
  const url = input.sourceUrl?.trim();
  if (url) {
    const normalized = normalizeClipUrl(url);
    if (normalized) return clipExternalId(normalized);
  }
  return undefined;
}

/** 标签归一：去空白、小写、去空、去重，超量截断。 */
export function normalizeIngestTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim().toLowerCase().slice(0, INGEST_TAG_MAX);
    if (!tag || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= INGEST_TAG_COUNT_MAX) break;
  }
  return out;
}

/** 幂等预查（供 HTML 投递在下载/本地化图片之前命中重复，避免白下图片）。 */
export async function findExistingIngest(
  userId: string,
  input: { sourceUrl?: string; externalId?: string; idempotencyKey?: string },
): Promise<{ docId: string; title: string } | null> {
  const externalId = ingestExternalId(input);
  if (!externalId) return null;
  const existing = await prisma.document.findFirst({
    where: { ownerId: userId, externalId },
    select: { id: true, title: true },
  });
  return existing ? { docId: existing.id, title: existing.title } : null;
}

/** 存库用的出处：合法 URL 存规范化形态，否则保留原值（仍作为溯源展示）。 */
function provenanceUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  return normalizeClipUrl(trimmed) ?? trimmed;
}

/**
 * 唯一落库入口：把外部正文变成一份 Inbox 草稿。
 *
 * 重复命中（同 owner + externalId）返回既有文档且 `duplicated: true`；
 * 并发撞唯一约束（P2002）时回查，语义相同。
 */
export async function ingestInboxContent(
  userId: string,
  input: IngestInput,
): Promise<IngestResult> {
  const source = input.channel?.trim() || input.sourceType;
  const staged = input.attachments ?? [];
  const content = input.content.trim();
  if (!content) {
    await discardStagedAttachments(staged);
    throw new IngestError("empty", "content 不能为空（去掉首尾空白后没有内容）");
  }
  if (content.length > IMPORT_FILE_MAX) {
    await discardStagedAttachments(staged);
    logEvent("external.ingest", { source, outcome: "error", reason: "markdown_too_large" });
    throw new IngestError("too_large", `正文超过 ${IMPORT_FILE_MAX} 字符上限`);
  }
  const externalId = ingestExternalId(input);
  const sourceUrl = provenanceUrl(input.sourceUrl);

  if (externalId) {
    const existing = await prisma.document.findFirst({
      where: { ownerId: userId, externalId },
      select: { id: true, title: true },
    });
    if (existing) {
      await discardStagedAttachments(staged);
      logEvent("external.ingest", {
        source,
        outcome: "duplicate",
        docId: existing.id,
      });
      return { docId: existing.id, title: existing.title, duplicated: true };
    }
  }

  const doc = createDoc({
    title: input.title?.trim().slice(0, INGEST_TITLE_MAX) || titleFromContent(content),
    content,
    inbox: true,
    tags: normalizeIngestTags(input.tags),
    sourceType: input.sourceType,
    sourceUrl,
    externalId,
    fetchedAt: input.fetchedAt ?? Date.now(),
  });

  let row: { id: string; title: string };
  try {
    // 文档与附件记录同事务：任一失败一起回滚，避免留下孤立附件行。
    row = await prisma.$transaction(async (tx) => {
      const created = await tx.document.create({
        data: { ...docWriteData(doc), ownerId: userId },
        select: { id: true, title: true },
      });
      if (staged.length > 0) {
        await tx.documentAttachment.createMany({
          data: staged.map((attachment) => ({
            id: attachment.id,
            ownerId: userId,
            documentId: created.id,
            storageKey: attachment.storageKey,
            originalName: attachment.originalName,
            mime: attachment.mime,
            size: attachment.size,
            width: attachment.width ?? null,
            height: attachment.height ?? null,
            sha256: attachment.sha256 ?? null,
          })),
        });
      }
      return created;
    });
  } catch (e) {
    // 事务回滚后附件行不存在：清掉暂存磁盘文件（失败 / 并发重复都要清）。
    await discardStagedAttachments(staged);
    // 并发投递同一 URL：唯一约束兜底，回查既有行按幂等返回。
    if ((e as { code?: string }).code === "P2002" && externalId) {
      const again = await prisma.document.findFirst({
        where: { ownerId: userId, externalId },
        select: { id: true, title: true },
      });
      if (again) {
        logEvent("external.ingest", {
          source,
          outcome: "duplicate",
          docId: again.id,
        });
        return { docId: again.id, title: again.title, duplicated: true };
      }
    }
    logEvent("external.ingest", {
      source,
      outcome: "error",
      reason: (e as Error).message.slice(0, 160),
    });
    throw e;
  }

  await snapshotDocument(row.id, "外部投递", userId);
  await syncDocumentLinks(row.id, userId, doc.content);
  await recordDocumentCreated({
    ownerId: userId,
    documentId: row.id,
    docKind: "",
    channel: "inbox",
    actorId: userId,
  });

  const imageEvent =
    input.imageStats &&
    input.imageStats.localized + input.imageStats.failed + input.imageStats.skipped > 0
      ? { images: input.imageStats }
      : {};
  logEvent("external.ingest", {
    source,
    outcome: "ok",
    docId: row.id,
    chars: content.length,
    ...imageEvent,
  });
  return { docId: row.id, title: row.title, duplicated: false };
}
