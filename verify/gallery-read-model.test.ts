/**
 * 图片画廊的守卫（图片画廊与对话图片引用方案 §5.3 / §6）：
 *
 * 1. 共享口径（游标 / 缩略图档位 / URL / URL 拼法）行为固定，改坏了首屏就分页错乱；
 * 2. 页面与画廊组件不得自己查库——读口径只能来自 `lib/media/gallery.ts`
 *    （AGENTS §7.2-15：页面不直接 prisma）。
 *
 * 跑法：npx vitest run verify/gallery-read-model.test.ts
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  decodeGalleryCursor,
  encodeGalleryCursor,
  galleryImageUrl,
  galleryThumbUrl,
  GALLERY_THUMB_WIDTHS,
  parseThumbWidth,
} from "../src/lib/media/gallery-shared";
import { galleryHref } from "../src/lib/media/gallery-href";

import { check } from "./_harness";

async function readSource(relative: string): Promise<string> {
  return readFile(path.join(process.cwd(), relative), "utf8");
}

async function main() {
  // ── 1. 游标：`(createdAt, id)` keyset ───────────────────────────
  const cursor = { createdAt: 1767000000000, id: "cm_abc123" };
  check(
    "游标编码后可原样解码（毫秒 + id）",
    JSON.stringify(decodeGalleryCursor(encodeGalleryCursor(cursor))) === JSON.stringify(cursor),
    encodeGalleryCursor(cursor),
  );
  check(
    "非法游标一律返回 null（不抛错、不退化成首页以外的行为）",
    decodeGalleryCursor("") === null &&
      decodeGalleryCursor("abc") === null &&
      decodeGalleryCursor("123:") === null &&
      decodeGalleryCursor(null) === null,
    String(decodeGalleryCursor("abc")),
  );

  // ── 2. 缩略图档位：只认白名单（生成侧与读取侧同源）────────────
  check(
    "缩略图档位只认 320 / 480，其余返回 null（回退原图）",
    GALLERY_THUMB_WIDTHS.every((width) => parseThumbWidth(String(width)) === width) &&
      parseThumbWidth("640") === null &&
      parseThumbWidth("abc") === null &&
      parseThumbWidth(null) === null,
    `${parseThumbWidth("640")}`,
  );
  check(
    "图片 / 缩略图 URL 走同一个鉴权出口",
    galleryImageUrl("a1") === "/api/attachments/a1" &&
      galleryThumbUrl("a1") === "/api/attachments/a1?w=480" &&
      galleryThumbUrl("a1", 320) === "/api/attachments/a1?w=320",
    galleryThumbUrl("a1", 320),
  );

  // ── 3. URL 状态：只写非默认参数（可分享、可后退）────────────────
  check(
    "galleryHref 只写非默认参数",
    galleryHref({}) === "/docs/gallery" &&
      galleryHref({ sort: "recent" as never }) === "/docs/gallery" &&
      galleryHref({ inbox: "formal", days: 7 }) === "/docs/gallery?inbox=formal&days=7",
    galleryHref({ inbox: "formal", days: 7 }),
  );
  check(
    "galleryHref 带上搜索词与索引分支",
    galleryHref({ q: " 架构图 ", idx: "idx1", source: "clip" }) ===
      "/docs/gallery?q=%E6%9E%B6%E6%9E%84%E5%9B%BE&source=clip&idx=idx1",
    galleryHref({ q: " 架构图 ", idx: "idx1", source: "clip" }),
  );
  check(
    "galleryHref 带上单篇文档与含共享（P1 深链）",
    galleryHref({ doc: "d1", shared: true }) === "/docs/gallery?doc=d1&shared=1",
    galleryHref({ doc: "d1", shared: true }),
  );

  // ── 4. 架构：页面不直接查库，读模型单点 ────────────────────────
  const page = await readSource("src/app/docs/gallery/page.tsx");
  check(
    "画廊页面走共享读模型（loadGalleryPage / loadGalleryStats）",
    page.includes("loadGalleryPage") && page.includes("loadGalleryStats"),
  );
  check(
    "画廊页面不直接 import prisma / 不自己拼附件查询",
    !page.includes("@/lib/db") && !page.includes("documentAttachment"),
  );

  const workspace = await readSource("src/components/gallery/GalleryWorkspace.tsx");
  check(
    "画廊客户端组件只走 HTTP 与共享类型，不碰服务端读模型 / prisma",
    workspace.includes("@/lib/queries/gallery") &&
      !workspace.includes("@/lib/db") &&
      !workspace.includes("@/lib/media/gallery\""),
  );

  const readModel = await readSource("src/lib/media/gallery.ts");
  check(
    "读模型的权限谓词与附件路由同源（docVisibleWhere + mergedDocWhere）",
    readModel.includes("docVisibleWhere") && readModel.includes("mergedDocWhere"),
  );
  check(
    "读模型用独立 count 返回 total（不是拿 take 结果当计数）",
    readModel.includes("documentAttachment.count"),
  );
  check(
    "单篇文档 / 含共享筛选进读模型（?doc= 走外键，共享走 searchAllDocumentIds 的 visibility）",
    readModel.includes("scope.docId") && readModel.includes("visibility: scope.viewer"),
  );
}

await main();
