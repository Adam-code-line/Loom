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
  IMAGE_THUMB_WIDTHS,
  parseThumbWidth,
  withBodyThumbWidth,
} from "../src/lib/media/gallery-shared";
import { galleryHref } from "../src/lib/media/gallery-href";
import {
  CAPTION_MAX_CHARS,
  captionEnabled,
  normalizeCaption,
} from "../src/lib/media/caption";
import { stripInlineImages } from "../src/lib/documents/images";
import { hasInlineImages } from "../src/lib/documents/image-externalize";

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
    "缩略图档位只认 320 / 480 / 960，其余返回 null（回退原图）",
    IMAGE_THUMB_WIDTHS.every((width) => parseThumbWidth(String(width)) === width) &&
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
  check(
    "正文渲染只给站内附件 URL 补 960 档（外链 / 已带参数 / data URL 不动）",
    withBodyThumbWidth("/api/attachments/abc") === "/api/attachments/abc?w=960" &&
      withBodyThumbWidth("/api/attachments/abc?w=480") === "/api/attachments/abc?w=480" &&
      withBodyThumbWidth("https://example.com/a.png") === "https://example.com/a.png" &&
      withBodyThumbWidth("data:image/png;base64,AAA") === "data:image/png;base64,AAA",
    withBodyThumbWidth("/api/attachments/abc"),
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

  // ── 5. 图片描述（P2）：归一与开关 ─────────────────────────────
  check(
    "描述归一：去前缀 / 引号，取首个非空行",
    normalizeCaption("图片描述：一只橘猫趴在键盘上\n第二行忽略") === "一只橘猫趴在键盘上" &&
      normalizeCaption("“架构图：三层服务”") === "架构图：三层服务",
    normalizeCaption("图片描述：一只橘猫趴在键盘上\n第二行忽略"),
  );
  check(
    "描述归一：空输入返回空串（调用方据此判定 empty_output）",
    normalizeCaption("   \n\t") === "" && normalizeCaption("") === "",
  );
  check(
    "描述超长截断到上限（带省略号）",
    normalizeCaption("图".repeat(CAPTION_MAX_CHARS + 20)).length === CAPTION_MAX_CHARS &&
      normalizeCaption("图".repeat(CAPTION_MAX_CHARS + 20)).endsWith("…"),
  );
  const previousFlag = process.env.LOOM_IMAGE_CAPTION;
  process.env.LOOM_IMAGE_CAPTION = "0";
  const disabled = captionEnabled();
  process.env.LOOM_IMAGE_CAPTION = previousFlag;
  check(
    "LOOM_IMAGE_CAPTION=0 关闭图片描述（默认开启）",
    disabled === false && captionEnabled() === true,
    `disabled=${disabled}`,
  );
  check(
    "视觉模型必须显式配置（不回落默认文本模型）",
    readModel.includes("IMAGE_CAPTION_MODEL") ||
      (await readSource("src/lib/media/caption.ts")).includes("IMAGE_CAPTION_MODEL"),
  );

  // ── 6. 定稿内联图外置化（P2）：派生口径内外置前后一致 ─────────
  const dataImage = "![用户附图 1](data:image/png;base64,QUJD)";
  const urlImage = "![用户附图 1](/api/attachments/att1)";
  check(
    "识别内联 data URL（仅当正文真的含图才跑外置管线）",
    hasInlineImages(`看图\n${dataImage}`) && !hasInlineImages(`看图\n${urlImage}`),
  );
  check(
    "派生路径对两种图片形态给出同一占位（外置化不改变检索 / 摘要口径）",
    stripInlineImages(dataImage) === "（附图：用户附图 1）" &&
      stripInlineImages(urlImage) === "（附图：用户附图 1）",
    `${stripInlineImages(dataImage)} / ${stripInlineImages(urlImage)}`,
  );
  const docsRoute = await readSource("src/app/api/documents/route.ts");
  check(
    "定稿落库先外置内联图再存版本（create 与 merge 两条路都接上）",
    docsRoute.includes("settleInlineImages") && docsRoute.includes("externalizeInlineImages"),
  );

  // ── 7. P3：主题页 / 索引页封面与「缺描述」筛选 ────────────────
  check(
    "读模型支持主题来源与缺描述筛选（topicId / captionMissing 进 buildWhere）",
    readModel.includes("scope.topicId") &&
      readModel.includes("scope.captionMissing") &&
      readModel.includes("captionRejected: false"),
  );
  check(
    "封面与计数只用正式文档（inbox:false）并排除被并页",
    readModel.includes("loadSourceImageBadges") &&
      readModel.includes("loadUncaptionedImageCounts") &&
      /inbox: false, \.\.\.mergedDocWhere\(\)/.test(readModel),
  );
  check(
    "galleryHref 承载 topic / 缺描述（URL 是唯一状态来源）",
    galleryHref({ topic: "t1" }) === "/docs/gallery?topic=t1" &&
      galleryHref({ topic: "t1", inbox: "formal", captionMissing: true }) ===
        "/docs/gallery?inbox=formal&topic=t1&caption=missing",
    galleryHref({ topic: "t1", inbox: "formal", captionMissing: true }),
  );
  const coverStrip = await readSource("src/components/wiki/IndexCoverStrip.tsx");
  check(
    "索引图片带无图不渲染（不造假视觉）且跳转带 inbox=formal",
    coverStrip.includes("if (total === 0) return null") && coverStrip.includes("inbox=formal"),
  );
  const topicWall = await readSource("src/components/wiki/TopicWall.tsx");
  check(
    "主题卡封面与图片数都进画廊（带 topic 与 inbox=formal）",
    topicWall.includes("card.imageCover") &&
      topicWall.includes("card.imageCount") &&
      topicWall.includes("topic=") &&
      topicWall.includes("inbox=formal"),
  );
  const wikiLoad = await readSource("src/lib/wiki/load.ts");
  check(
    "主题卡图片数 / 封面一次批量取（不逐卡查库）",
    wikiLoad.includes("loadSourceImageBadges") && !wikiLoad.includes("await loadSourceImageBadges(ownerId, [id])"),
  );
  const homeSections = await readSource("src/components/wiki/WikiHomeSections.tsx");
  const sectionPortal = await readSource("src/components/wiki/WikiSectionPortal.tsx");
  check(
    "首页精选 / 分区瓦片 / 简介卡同用封面（索引子树一次批量取，无图不占位）",
    readModel.includes("loadIndexCovers") &&
      (await readSource("src/lib/wiki/navigation.ts")).includes("indexCovers") &&
      homeSections.includes("lead.imageCover") &&
      homeSections.includes("card.imageCover") &&
      sectionPortal.includes("tile.imageCover") &&
      sectionPortal.includes("cover.thumbUrl"),
  );
  const docCardGrid = await readSource("src/components/docs/DocCardGrid.tsx");
  check(
    "全部文档网格卡复用封面（批量取、无图不占位、整卡仍是文档入口）",
    docCardGrid.includes("<GalleryImage") &&
      docCardGrid.includes("covers?.get(doc.id)") &&
      (await readSource("src/app/docs/all/page.tsx")).includes("loadSourceImageBadges"),
  );
  const issuesPage = await readSource("src/app/docs/wiki/issues/page.tsx");
  check(
    "体检问题页对图片缺描述给出画廊筛选入口",
    issuesPage.includes("images_missing_caption") && issuesPage.includes("caption=missing"),
  );

  // ── 8. 图片加载占位：同一份 GalleryImage 覆盖网格 / 详情 / 右栏 ──
  const image = await readSource("src/components/gallery/GalleryImage.tsx");
  check(
    "占位骨架复用全局 shimmer，并在 reduced-motion 下停",
    image.includes("shimmer") &&
      image.includes("animate-shimmer") &&
      image.includes("motion-reduce:animate-none"),
  );
  check(
    "加载完成淡入 + 失败态不伪造占位图（ImageOff）",
    image.includes("opacity-0") &&
      image.includes("opacity-100") &&
      image.includes("transition-opacity") &&
      image.includes("ImageOff") &&
      image.includes("onError"),
  );
  check(
    "命中缓存 / SSR 时 onLoad 漏掉也不会卡在骨架（complete 补判）",
    image.includes("img.complete") && image.includes("naturalWidth"),
  );
  check(
    "网格 / 详情 / 右栏预览共用 GalleryImage（不再各自裸 img）",
    (await readSource("src/components/gallery/GalleryMasonry.tsx")).includes(
      "<GalleryImage",
    ) &&
      (await readSource("src/components/gallery/GalleryWorkspace.tsx")).includes(
        "<GalleryImage",
      ) &&
      (await readSource("src/components/chat/ChatImageGalleryPanel.tsx")).includes(
        "<GalleryImage",
      ),
  );
}

await main();
