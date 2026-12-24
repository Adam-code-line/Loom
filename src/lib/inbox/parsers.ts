import { Buffer } from "node:buffer";

import { CONTENT_MAX_CHARS, INGEST_FILE_MAX_BYTES } from "@/lib/limits";
import { htmlToMarkdown } from "@/lib/wiki/markdown";

/**
 * 摄入解析器注册表（批 4 A5 / R3）。
 *
 * 为什么是一张表而不是一串 if：入口（网页剪藏 / Inbox / 上传 / 邮件 / 导入）
 * 只负责鉴权与幂等键，"二进制 → Markdown"这一步全部交给这里。加一种格式
 * 只改本文件，不改五个调用点。
 *
 * 三条边界：
 *  1. **懒加载重依赖**：PDF / DOCX 解析库只在真的解析该格式时才 import，
 *     普通文本入库不为它们付加载成本；
 *  2. **失败要能分类**：`ParseError.reason` 给调用方决定 HTTP 码与降级方式
 *     （扫描件无文字层 ≠ 文件损坏 ≠ 格式不支持）；
 *  3. **上限双闸**：原始字节 `INGEST_FILE_MAX_BYTES`、解析后正文字符
 *     `CONTENT_MAX_CHARS`，与入库内核同一口径（不在这里另起一套）。
 */

export type IngestFormat = "markdown" | "text" | "html" | "pdf" | "docx";

export type ParseFailureReason =
  | "unsupported_type"
  | "empty"
  | "no_text_layer"
  | "parse_failed"
  | "too_large";

export class ParseError extends Error {
  constructor(
    readonly reason: ParseFailureReason,
    message: string,
  ) {
    super(message);
    this.name = "ParseError";
  }
}

export interface IngestParseInput {
  bytes: Uint8Array;
  filename: string;
  /** 客户端自报的 MIME 只作辅助线索，判定始终以扩展名 + 魔数为准。 */
  mime?: string;
}

export interface IngestParsed {
  markdown: string;
  title?: string;
  format: IngestFormat;
  /** 只记结构与数字，不记内容（可观测性 §5.9）。 */
  meta?: { pages?: number; warnings?: number };
}

export interface IngestParser {
  format: IngestFormat;
  /** 给用户看的格式名（错误文案里用）。 */
  label: string;
  /** 小写扩展名，含点。 */
  extensions: readonly string[];
  mimeTypes: readonly string[];
  parse(input: IngestParseInput): Promise<IngestParsed>;
}

/** 文件名 → 标题：去目录、去扩展名、压空白、截 40 字（与定稿同口径）。 */
export function titleFromIngestFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const stem = base
    .replace(/\.[a-z0-9]{1,8}$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return (stem || "未命名文档").slice(0, 40);
}

/** 统一正文归一：CRLF、行尾空白、连续空行；不做内容改写。 */
export function normalizeExtractedText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeUtf8(bytes: Uint8Array): string {
  // fatal: false —— 老文件可能不是严格 UTF-8，替换字符比整个失败更可用。
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function titleFromHtml(html: string): string | undefined {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match) return undefined;
  const title = decodeHtmlEntities(match[1])
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return title || undefined;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

const markdownParser: IngestParser = {
  format: "markdown",
  label: "Markdown",
  extensions: [".md", ".markdown", ".mdx"],
  mimeTypes: ["text/markdown", "text/x-markdown"],
  async parse(input) {
    return { markdown: decodeUtf8(input.bytes), format: "markdown" };
  },
};

const textParser: IngestParser = {
  format: "text",
  label: "纯文本",
  extensions: [".txt", ".text", ".log", ".csv"],
  mimeTypes: ["text/plain", "text/csv"],
  async parse(input) {
    return { markdown: decodeUtf8(input.bytes), format: "text" };
  },
};

const htmlParser: IngestParser = {
  format: "html",
  label: "HTML",
  extensions: [".html", ".htm"],
  mimeTypes: ["text/html", "application/xhtml+xml"],
  async parse(input) {
    const html = decodeUtf8(input.bytes);
    return {
      markdown: htmlToMarkdown(html),
      title: titleFromHtml(html),
      format: "html",
    };
  },
};

const pdfParser: IngestParser = {
  format: "pdf",
  label: "PDF",
  extensions: [".pdf"],
  mimeTypes: ["application/pdf"],
  async parse(input) {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const doc = await getDocumentProxy(input.bytes);
    const result = await extractText(doc, { mergePages: true });
    const merged = Array.isArray(result.text) ? result.text.join("\n\n") : result.text;
    return {
      markdown: merged,
      format: "pdf",
      meta: { pages: result.totalPages },
    };
  },
};

const docxParser: IngestParser = {
  format: "docx",
  label: "Word (.docx)",
  extensions: [".docx"],
  mimeTypes: [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  async parse(input) {
    const mammoth = (await import("mammoth")).default;
    const result = await mammoth.convertToHtml({ buffer: Buffer.from(input.bytes) });
    return {
      markdown: htmlToMarkdown(result.value),
      format: "docx",
      meta: { warnings: result.messages.length },
    };
  },
};

/** 注册表（顺序即判定优先级：扩展名唯一，不冲突）。 */
export const INGEST_PARSERS: readonly IngestParser[] = [
  markdownParser,
  htmlParser,
  docxParser,
  pdfParser,
  textParser,
];

/** 按文件名（优先）或 MIME 找解析器；找不到返回 null。 */
export function resolveParser(filename: string, mime?: string): IngestParser | null {
  const lower = filename.toLowerCase();
  for (const parser of INGEST_PARSERS) {
    if (parser.extensions.some((ext) => lower.endsWith(ext))) return parser;
  }
  const normalizedMime = mime?.split(";")[0]?.trim().toLowerCase();
  if (normalizedMime) {
    for (const parser of INGEST_PARSERS) {
      if (parser.mimeTypes.includes(normalizedMime)) return parser;
    }
  }
  return null;
}

export function isSupportedIngestFile(filename: string, mime?: string): boolean {
  return resolveParser(filename, mime) !== null;
}

/** 供 UI 展示的可接受扩展名清单（单一来源）。 */
export function supportedIngestExtensions(): string[] {
  return INGEST_PARSERS.flatMap((parser) => [...parser.extensions]);
}

/**
 * 解析入口：大小 / 空 / 格式三道判定 + 统一归一 + 正文上限。
 *
 * 失败一律抛 `ParseError`（带可判定 reason），调用方据此映射状态码并记
 * `inbox.parse` 事件；**不在这里写库、不在这里决定降级方式**。
 */
export async function parseIngestFile(input: IngestParseInput): Promise<IngestParsed> {
  const size = input.bytes.byteLength;
  if (size <= 0) throw new ParseError("empty", "文件是空的");
  if (size > INGEST_FILE_MAX_BYTES) {
    throw new ParseError(
      "too_large",
      `文件不能超过 ${Math.round(INGEST_FILE_MAX_BYTES / 1024 / 1024)}MB`,
    );
  }
  const parser = resolveParser(input.filename, input.mime);
  if (!parser) {
    throw new ParseError("unsupported_type", "不支持的文件格式（支持 Markdown / 文本 / HTML / PDF / Word）");
  }

  let parsed: IngestParsed;
  try {
    parsed = await parser.parse(input);
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 160);
    throw new ParseError("parse_failed", `${parser.label} 解析失败：${detail}`);
  }

  const markdown = normalizeExtractedText(parsed.markdown ?? "");
  if (!markdown) {
    // PDF 的空结果通常不是"文件坏了"，而是扫描件没有文字层——区分开。
    if (parser.format === "pdf") {
      throw new ParseError(
        "no_text_layer",
        "这份 PDF 没有可提取的文字层（可能是扫描件或整页图片）",
      );
    }
    throw new ParseError("empty", `${parser.label} 里没有可提取的正文`);
  }
  if (markdown.length > CONTENT_MAX_CHARS) {
    throw new ParseError(
      "too_large",
      `解析出的正文超过 ${Math.round(CONTENT_MAX_CHARS / 1024)}K 字符上限`,
    );
  }
  return {
    ...parsed,
    markdown,
    title: parsed.title?.trim() || titleFromIngestFilename(input.filename),
  };
}
