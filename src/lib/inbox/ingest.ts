import { docWriteData } from "@/lib/db-mappers";
import { prisma } from "@/lib/db";
import { snapshotDocument } from "@/lib/documents/revisions";
import { createDoc } from "@/lib/documents/types";
import { logEvent } from "@/lib/observability";
import { clipExternalId, normalizeClipUrl } from "@/lib/wiki/clip";
import { contentHash } from "@/lib/wiki/content-hash";
import { IMPORT_FILE_MAX } from "@/lib/wiki/import-md";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";

/**
 * 外部内容入库内核（docs/外部内容投递入口方案.md §3.1）。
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

/** 入库来源（sourceType 列）；`api` 是通用投递，`clip` 是服务端抓取，`email` 留给 IMAP worker。 */
export type IngestSource = "api" | "clip" | "email" | "mcp";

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
   * 显式幂等键（邮件 Message-ID 这类由适配器自己算的场景）。
   * 优先级：externalId > sourceUrl > idempotencyKey。
   */
  externalId?: string;
  /** 无 URL 时用于幂等的客户端键；不传则不承诺幂等。 */
  idempotencyKey?: string;
  tags?: string[];
  /** 审计里的细粒度来源（api / shortcut / extension / email），缺省用 sourceType。 */
  channel?: string;
  /** 抓取时间；缺省取当前时间。 */
  fetchedAt?: number;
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

export const INGEST_TITLE_MAX = 60;
export const INGEST_TAG_MAX = 40;
export const INGEST_TAG_COUNT_MAX = 10;
export const INGEST_IDEMPOTENCY_KEY_MAX = 200;
export const INGEST_SOURCE_URL_MAX = 2000;

/** 标题回退：正文第一个非空行，去掉 heading/列表前缀。 */
export function titleFromContent(content: string, fallback = "外部内容"): string {
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const plain = trimmed.replace(/^#{1,6}\s+/, "").replace(/^[-*+]\s+/, "").trim();
    if (plain) return plain.slice(0, 40);
  }
  return fallback;
}

/**
 * 幂等键：显式 key > 规范化 URL > 客户端 idempotencyKey。
 *
 * URL 一律走 `clipExternalId`（与剪藏同键），这就是"同一 URL 两入口只生成一份"的落地。
 */
export function ingestExternalId(input: {
  sourceUrl?: string;
  externalId?: string;
  idempotencyKey?: string;
}): string | undefined {
  const explicit = input.externalId?.trim();
  if (explicit) return explicit;
  const url = input.sourceUrl?.trim();
  if (url) {
    const normalized = normalizeClipUrl(url);
    if (normalized) return clipExternalId(normalized);
  }
  const key = input.idempotencyKey?.trim();
  if (key) return contentHash(`api:${key}`);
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
  const content = input.content.trim();
  if (!content) {
    throw new IngestError("empty", "content 不能为空（去掉首尾空白后没有内容）");
  }
  if (content.length > IMPORT_FILE_MAX) {
    throw new IngestError("too_large", `正文超过 ${IMPORT_FILE_MAX} 字符上限`);
  }

  const source = input.channel?.trim() || input.sourceType;
  const externalId = ingestExternalId(input);
  const sourceUrl = provenanceUrl(input.sourceUrl);

  if (externalId) {
    const existing = await prisma.document.findFirst({
      where: { ownerId: userId, externalId },
      select: { id: true, title: true },
    });
    if (existing) {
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
    row = await prisma.document.create({
      data: { ...docWriteData(doc), ownerId: userId },
      select: { id: true, title: true },
    });
  } catch (e) {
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

  logEvent("external.ingest", {
    source,
    outcome: "ok",
    docId: row.id,
    chars: content.length,
  });
  return { docId: row.id, title: row.title, duplicated: false };
}
