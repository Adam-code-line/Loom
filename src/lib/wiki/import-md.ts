import { logEvent } from "@/lib/observability";
import { createDoc, type Doc } from "@/lib/documents/types";
import { docWriteData } from "@/lib/db-mappers";
import { snapshotDocument } from "@/lib/documents/revisions";
import { syncDocumentLinks } from "@/lib/wiki/links-sync";
import { scheduleSemantics } from "@/lib/context/semantics";
import { prisma } from "@/lib/db";
import type { ToolExecContext } from "@/lib/extensions/types";
import { CONTENT_MAX_CHARS } from "@/lib/limits";

/**
 * Markdown 批量导入（智库可感知方案 阶段四 G）：老资料迁移是冷启动的最短路径——
 * 50 篇笔记拖进来，图谱"星云"瞬间点亮（导入完成的奖励画面就是 /docs/graph）。
 *
 * 纯函数（文件筛选 / 标题推断 / front-matter / 上传切片）独立导出，verify 直测；
 * IO 层 importMarkdownFiles 是唯一落库入口（/api/wiki/import 调这里）。
 *
 * 口径（方案 §四 G）：
 *   - 只收 `.md` / `.markdown`，每文件一篇文档（文件名=标题、内容=正文）；
 *   - 导入即转正（inbox=false）——这是用户自己的资料，不是 AI 整理草稿，
 *     直接进 /docs 主列表与检索；语义字段照常后台排程；
 *   - AI 建议标签**不做勾选项**：语义生成管线本来就后台把标签并入有效 tags，勾选是重复开关
 *     （实施偏离，已记文档）；
 *   - 分期内不做：docx/pdf 解析、网页剪藏、Notion 直迁（方案 §四 G 明示）。
 */

/** 单文件上限（512K 字符 ≈ 一篇超长笔记）；超出的在客户端就被拦下并说明原因。 */
export const IMPORT_FILE_MAX = CONTENT_MAX_CHARS;

/** 单次导入上限：验收口径是 50 篇 ≤ 5s，100 是防呆余量，再多分两次导。 */
export const IMPORT_MAX_FILES = 100;

/** 客户端分批上传的批大小：进度条的真实刻度（一批 = 一次 POST）。 */
export const IMPORT_BATCH_SIZE = 10;

const MARKDOWN_EXTENSIONS = [".md", ".markdown"];

/** 是不是可导入的 Markdown 文件名（大小写不敏感）。 */
export function isMarkdownFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return MARKDOWN_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/**
 * 文件名 → 文档标题：去目录路径、去扩展名、压空白、截 40 字（与定稿同口径）。
 * 空名（".md" 这种）回落"未命名文档"。
 */
export function titleFromFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const stem = base.replace(/\.(md|markdown)$/i, "").replace(/\s+/g, " ").trim();
  if (!stem) return "未命名文档";
  return stem.slice(0, 40);
}

/**
 * front-matter 轻解析：只认文件以 `---` 行开头、且能找到闭合 `---` 行的形态。
 * 取 title / tags 两个字段（tags 支持行内数组与逗号分隔），其余字段忽略但
 * **整段从正文剥离**——用户笔记里的 YAML 头不是内容。
 * 没有 / 格式坏 → 返回 null，正文原样保留（宁要诚实降级，不要猜）。
 */
export function parseFrontMatter(content: string): {
  title?: string;
  tags: string[];
  body: string;
} | null {
  if (!content.startsWith("---")) return null;
  const firstLineBreak = content.indexOf("\n");
  if (firstLineBreak === -1 || content.slice(0, firstLineBreak).trim() !== "---") {
    return null;
  }
  const closing = content.slice(firstLineBreak + 1).match(/^---\s*$/m);
  if (!closing || closing.index === undefined) return null;

  const head = content.slice(firstLineBreak + 1, firstLineBreak + 1 + closing.index);
  const attrs: Record<string, string> = {};
  for (const line of head.split("\n")) {
    const m = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (m) attrs[m[1].toLowerCase()] = m[2].trim();
  }

  let tags: string[] = [];
  const rawTags = attrs.tags?.replace(/^\[|\]$/g, "") ?? "";
  if (rawTags) {
    tags = rawTags
      .split(",")
      .map((t) => t.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean)
      .slice(0, 10);
  }
  const title = attrs.title?.replace(/^["']|["']$/g, "").slice(0, 40);

  return {
    title: title || undefined,
    tags,
    body: content.slice(firstLineBreak + 1 + closing.index + closing[0].length).replace(/^\n+/, ""),
  };
}

export interface ImportCandidate {
  name: string;
  content: string;
}

export interface ImportReject {
  name: string;
  reason: "not-markdown" | "too-large" | "duplicate" | "over-limit";
}

export interface ImportSelection {
  accepted: ImportCandidate[];
  rejected: ImportReject[];
}

/**
 * 文件清单 → 可导入集合（客户端选择阶段的同一套规则，服务端执行前再跑一遍
 * 当双闸）。同名（不分路径）视为重复：后到者拒——一次拖拽里同名文件几乎必是
 * 同一篇，静默双份入库会让列表出现"幽灵副本"。
 */
export function selectImportable(
  files: Array<{ name: string; content: string }>,
  maxFiles: number = IMPORT_MAX_FILES,
  fileMax: number = IMPORT_FILE_MAX,
): ImportSelection {
  const accepted: ImportCandidate[] = [];
  const rejected: ImportReject[] = [];
  // 去重键是**标题主干**（去路径去扩展名）而不是原始文件名：a.md 与 sub/a.md
  // 落库后都是《a》——按原始名去重会放过这对"幽灵副本"（回归测试抓过）。
  const seen = new Set<string>();

  for (const file of files) {
    if (accepted.length >= maxFiles) {
      rejected.push({ name: file.name, reason: "over-limit" });
      continue;
    }
    if (!isMarkdownFilename(file.name)) {
      rejected.push({ name: file.name, reason: "not-markdown" });
      continue;
    }
    if (file.content.length > fileMax) {
      rejected.push({ name: file.name, reason: "too-large" });
      continue;
    }
    const key = titleFromFilename(file.name);
    if (seen.has(key)) {
      rejected.push({ name: file.name, reason: "duplicate" });
      continue;
    }
    seen.add(key);
    accepted.push(file);
  }
  return { accepted, rejected };
}

/** 分批上传的切片（进度条的真实刻度）。 */
export function chunkForUpload<T>(items: T[], size: number = IMPORT_BATCH_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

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
