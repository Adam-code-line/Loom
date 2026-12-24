/**
 * 摄入解析器注册表（批 4 A5）的回归：路由判定 / 归一 / 失败分类 / 入口接线。
 *
 *   npx vitest run verify/inbox-parsers.test.ts
 *
 * 覆盖：
 *   1. 扩展名与 MIME 的解析器判定（含未知类型）；
 *   2. 文本 / Markdown / HTML 的解析与标题推断；
 *   3. 失败分类：空文件、超大、伪造 PDF（结构损坏 → parse_failed）；
 *   4. 静态守卫：上传入口只走唯一入库内核、失败分支清理暂存原文、事件已登记。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import { INGEST_FILE_MAX_BYTES } from "../src/lib/limits";
import {
  INGEST_PARSERS,
  ParseError,
  isSupportedIngestFile,
  normalizeExtractedText,
  parseIngestFile,
  resolveParser,
  supportedIngestExtensions,
  titleFromIngestFilename,
} from "../src/lib/inbox/parsers";

const ROOT = path.resolve(__dirname, "..");

function read(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("解析器判定", () => {
  it("按扩展名命中（大小写不敏感）", () => {
    expect(resolveParser("note.MD")?.format).toBe("markdown");
    expect(resolveParser("report.pdf")?.format).toBe("pdf");
    expect(resolveParser("方案.docx")?.format).toBe("docx");
    expect(resolveParser("page.html")?.format).toBe("html");
    expect(resolveParser("log.txt")?.format).toBe("text");
    expect(resolveParser("data.csv")?.format).toBe("text");
  });

  it("扩展名不认识时按 MIME 兜底", () => {
    expect(resolveParser("blob", "application/pdf")?.format).toBe("pdf");
    expect(resolveParser("blob", "text/markdown; charset=utf-8")?.format).toBe("markdown");
  });

  it("未知格式返回 null / false", () => {
    expect(resolveParser("photo.png")).toBeNull();
    expect(isSupportedIngestFile("archive.zip")).toBe(false);
  });

  it("注册表扩展名唯一且覆盖五种格式", () => {
    expect(new Set(INGEST_PARSERS.map((p) => p.format)).size).toBe(INGEST_PARSERS.length);
    expect([...INGEST_PARSERS.map((p) => p.format)].sort()).toEqual([
      "docx",
      "html",
      "markdown",
      "pdf",
      "text",
    ]);
    const exts = supportedIngestExtensions();
    expect(new Set(exts).size).toBe(exts.length);
  });
});

describe("标题与正文归一", () => {
  it("文件名 → 标题：去目录 / 去扩展名 / 压空白 / 截断", () => {
    expect(titleFromIngestFilename("/tmp/季度 复盘.pdf")).toBe("季度 复盘");
    expect(titleFromIngestFilename("a/b/c.md")).toBe("c");
    expect(titleFromIngestFilename(".md")).toBe("未命名文档");
    expect(titleFromIngestFilename(`${"长".repeat(60)}.txt`).length).toBe(40);
  });

  it("归一：CRLF、行尾空白、连续空行", () => {
    expect(normalizeExtractedText("a  \r\n\r\n\r\n\r\nb\n")).toBe("a\n\nb");
  });
});

describe("文本类解析", () => {
  it("Markdown 原样保留（不做清洗）", async () => {
    const parsed = await parseIngestFile({
      filename: "笔记.md",
      bytes: utf8("# 标题\n\n正文 `code`"),
    });
    expect(parsed.format).toBe("markdown");
    expect(parsed.markdown).toBe("# 标题\n\n正文 `code`");
    expect(parsed.title).toBe("笔记");
  });

  it("HTML 转 Markdown 并取 <title>", async () => {
    const parsed = await parseIngestFile({
      filename: "page.html",
      bytes: utf8(
        "<html><head><title>季度 &amp; 复盘</title></head><body><h1>要点</h1><p>正文</p><script>bad()</script></body></html>",
      ),
    });
    expect(parsed.format).toBe("html");
    expect(parsed.title).toBe("季度 & 复盘");
    expect(parsed.markdown).toContain("# 要点");
    expect(parsed.markdown).toContain("正文");
    expect(parsed.markdown).not.toContain("bad()");
  });
});

describe("失败分类", () => {
  it("空文件 → empty", async () => {
    await expect(parseIngestFile({ filename: "a.md", bytes: new Uint8Array() })).rejects.toMatchObject({
      reason: "empty",
    });
  });

  it("超过字节上限 → too_large", async () => {
    const big = new Uint8Array(INGEST_FILE_MAX_BYTES + 1);
    await expect(parseIngestFile({ filename: "a.txt", bytes: big })).rejects.toMatchObject({
      reason: "too_large",
    });
  });

  it("未知格式 → unsupported_type", async () => {
    await expect(
      parseIngestFile({ filename: "a.png", bytes: utf8("not an image") }),
    ).rejects.toMatchObject({ reason: "unsupported_type" });
  });

  it("结构损坏的 PDF → parse_failed（不抛裸错误）", async () => {
    const error = await parseIngestFile({
      filename: "broken.pdf",
      bytes: utf8("%PDF-1.4\nthis is not a real pdf"),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ParseError);
    expect((error as ParseError).reason).toBe("parse_failed");
  });
});

describe("静态守卫：上传入口接线", () => {
  const route = read("src/app/api/inbox/upload/route.ts");

  it("只走唯一入库内核，不自己建文档", () => {
    expect(route).toContain("ingestInboxContent");
    expect(route.includes("prisma.document.create")).toBe(false);
  });

  it("解析失败仍留档：暂存原文 + 失败时清理", () => {
    expect(route).toContain("stageOriginal");
    expect(route).toContain("discardStagedAttachments");
    expect(route).toContain("inbox.parse");
  });

  it("事件已在可观测性清单登记", () => {
    expect(read("src/lib/observability.ts")).toContain('"inbox.parse"');
  });
});
