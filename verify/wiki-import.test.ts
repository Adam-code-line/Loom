/**
 * Markdown 批量导入（智库可感知方案 阶段四 G）的回归：纯逻辑，不连库。
 *
 *   npx vitest run verify/wiki-import.test.ts
 *
 * 覆盖：
 *   1. 文件名判定与标题推断（路径/扩展名/空白/截断/空名兜底）
 *   2. front-matter 轻解析（title/tags 提取、正文剥离、缺失与坏格式原样保留）
 *   3. 选择双闸（非 md 拒、超大拒、同名去重、上限截断，原因如实体给）
 *   4. 上传切片（进度条刻度）
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  IMPORT_MAX_FILES,
  chunkForUpload,
  isMarkdownFilename,
  parseFrontMatter,
  selectImportable,
  titleFromFilename,
} from "../src/lib/wiki/import-md-pure";

describe("文件名与标题", () => {
  it("只认 .md / .markdown（大小写不敏感），其它扩展名拒", () => {
    expect(isMarkdownFilename("a.md")).toBe(true);
    expect(isMarkdownFilename("笔记.MD")).toBe(true);
    expect(isMarkdownFilename("x.Markdown")).toBe(true);
    expect(isMarkdownFilename("x.txt")).toBe(false);
    expect(isMarkdownFilename("x.docx")).toBe(false);
    expect(isMarkdownFilename("md")).toBe(false);
  });

  it("标题：去路径、去扩展名、压空白、截 40、空名兜底", () => {
    expect(titleFromFilename("docs/笔记/Q3 复盘.md")).toBe("Q3 复盘");
    expect(titleFromFilename("C:\\a\\b\\plan.markdown")).toBe("plan");
    expect(titleFromFilename("a    b.md")).toBe("a b");
    expect(titleFromFilename(`${"长".repeat(50)}.md`)).toHaveLength(40);
    expect(titleFromFilename(".md")).toBe("未命名文档");
  });
});

describe("front-matter 轻解析", () => {
  it("取 title/tags 并剥离整段头部", () => {
    const r = parseFrontMatter(
      '---\ntitle: 定价笔记\ntags: [定价, 复盘]\nstatus: draft\n---\n\n正文第一段。',
    );
    expect(r).not.toBeNull();
    expect(r!.title).toBe("定价笔记");
    expect(r!.tags).toEqual(["定价", "复盘"]);
    expect(r!.body).toBe("正文第一段。");
    expect(r!.body).not.toContain("status");
  });

  it("tags 逗号分隔与引号剥离；无 tags 字段得空数组", () => {
    expect(parseFrontMatter("---\ntags: a, \"b c\"\n---\nX")!.tags).toEqual(["a", "b c"]);
    expect(parseFrontMatter("---\ntitle: 只有标题\n---\nX")!.tags).toEqual([]);
  });

  it("没有 / 格式坏的 front-matter 返回 null（正文原样保留，不猜）", () => {
    expect(parseFrontMatter("普通正文")).toBeNull();
    expect(parseFrontMatter("---\ntitle: 没闭合")).toBeNull();
    expect(parseFrontMatter("xxx\n---\ntitle: 不在开头\n---")).toBeNull();
    // 文件名标题兜底由调用方处理：title 缺省时 parseFrontMatter 只给 undefined。
    expect(parseFrontMatter("---\ntags: [a]\n---\n正文")!.title).toBeUndefined();
  });
});

describe("选择双闸（客户端与服务端同一纯函数）", () => {
  it("非 Markdown / 超大 / 重名 / 超上限，逐一拒并给原因", () => {
    const sel = selectImportable(
      [
        { name: "a.md", content: "A" },
        { name: "b.txt", content: "B" },
        { name: "c.md", content: "x".repeat(600 * 1024) },
        { name: "a.md", content: "A2" }, // 同名：后到者拒
        { name: "sub/a.md", content: "A3" }, // 名字带路径但 name 相同——调用方已展开，视为重名
      ],
      IMPORT_MAX_FILES,
      512 * 1024,
    );
    expect(sel.accepted.map((f) => f.name)).toEqual(["a.md"]);
    expect(sel.rejected).toEqual([
      { name: "b.txt", reason: "not-markdown" },
      { name: "c.md", reason: "too-large" },
      { name: "a.md", reason: "duplicate" },
      { name: "sub/a.md", reason: "duplicate" },
    ]);
  });

  it("上限截断：超出部分拒为 over-limit，先进者保留", () => {
    const files = Array.from({ length: 8 }, (_, i) => ({ name: `n${i}.md`, content: "x" }));
    const sel = selectImportable(files, 5, 512 * 1024);
    expect(sel.accepted).toHaveLength(5);
    expect(sel.rejected).toHaveLength(3);
    expect(sel.rejected.every((r) => r.reason === "over-limit")).toBe(true);
  });
});

describe("上传切片（真实进度刻度）", () => {
  it("批大小切片、尾批不足、空输入", () => {
    expect(chunkForUpload([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkForUpload([], 3)).toEqual([]);
    const items = Array.from({ length: 25 }, (_, i) => i);
    expect(chunkForUpload(items)).toHaveLength(3); // 默认批 10
  });
});

describe("分层守卫：客户端不得拖入服务端 IO", () => {
  const pureSrc = readFileSync("src/lib/wiki/import-md-pure.ts", "utf8");
  const clientSrc = readFileSync("src/components/wiki/WikiImport.tsx", "utf8");

  it("import-md-pure 只依赖 @/lib/limits，不 import 任何服务端 IO", () => {
    const forbidden = [
      '@/lib/db"',
      "@/lib/context",
      "@/lib/agent",
      "@/lib/documents/revisions",
      "@/lib/documents/derived-write",
      "@/lib/wiki/links-sync",
    ];
    for (const frag of forbidden) {
      expect(pureSrc, `纯模块不应 import ${frag}`).not.toContain(frag);
    }
    expect(pureSrc).toContain('from "@/lib/limits"');
  });

  it("WikiImport（use client）只从纯模块取符号，不直接 import 落库 IO 模块", () => {
    // 若回退到 import-md（IO 模块），会把 prisma → pg → node 内置 dns 拖进
    // 浏览器 bundle，next build 报 "Module not found: Can't resolve 'dns'"。
    expect(clientSrc).toContain('from "@/lib/wiki/import-md-pure"');
    expect(clientSrc).not.toContain('from "@/lib/wiki/import-md"');
  });
});
