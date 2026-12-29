/**
 * 附件读取链路的守卫（图片存储与加载策略方案 §3.4 / §3.5 / P0）：
 *
 * 1. 弱 ETag 的形态与 `If-None-Match` 判定（GET 用弱比较）；
 * 2. 回退原图时 ETag 必须切 `orig` 形态，否则同一 URL 两种字节会校验错配；
 * 3. 正文渲染只加 `?w=960`，`Document.content` 与派生路径不能被污染；
 * 4. 缩略图同档位并发共享一次生成（否则首屏会跑多遍 sharp）。
 *
 * 跑法：npx vitest run verify/attachment-read.test.ts
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { buildAttachmentEtag, matchesIfNoneMatch } from "../src/lib/media/attachment-etag";

import { check } from "./_harness";

async function readSource(relative: string): Promise<string> {
  return readFile(path.join(process.cwd(), relative), "utf8");
}

async function main() {
  // ── 1. ETag 形态：只在档位与原图之间切，不掺其它变量 ─────────────
  check(
    "原图 ETag 用 orig 形态（缩略失败回退时同形）",
    buildAttachmentEtag("abc-123", null) === 'W/"abc-123:orig"',
    buildAttachmentEtag("abc-123", null),
  );
  check(
    "缩略图 ETag 带档位（两档互不相等）",
    buildAttachmentEtag("abc-123", 320) === 'W/"abc-123:320"' &&
      buildAttachmentEtag("abc-123", 960) !== buildAttachmentEtag("abc-123", 480),
    buildAttachmentEtag("abc-123", 960),
  );

  // ── 2. If-None-Match：弱比较 + 列表 + * + 空头 ─────────────────
  const etag = buildAttachmentEtag("abc-123", 320);
  check(
    "同标签（带不带 W/）都命中",
    matchesIfNoneMatch(etag, etag) && matchesIfNoneMatch('"abc-123:320"', etag),
    etag,
  );
  check(
    "不同档位 / 不同文件不命中",
    !matchesIfNoneMatch(buildAttachmentEtag("abc-123", 480), etag) &&
      !matchesIfNoneMatch(buildAttachmentEtag("other", 320), etag),
    etag,
  );
  check(
    "逗号列表与 * 命中；空头不命中",
    matchesIfNoneMatch(`"x:1", ${etag}`, etag) &&
      matchesIfNoneMatch("*", etag) &&
      !matchesIfNoneMatch(null, etag) &&
      !matchesIfNoneMatch("", etag),
    etag,
  );

  // ── 3. 路由：鉴权唯一出口 + 304 + ETag 头 ─────────────────────
  const route = await readSource("src/app/api/attachments/[id]/route.ts");
  check(
    "附件路由用统一 ETag 并对命中回 304",
    route.includes("buildAttachmentEtag(") &&
      route.includes("matchesIfNoneMatch(") &&
      route.includes("status: 304") &&
      route.includes("ETag: etag"),
    "",
  );
  check(
    "回退原图时 servedWidth 为 null（ETag 切 orig）",
    route.includes("servedWidth") &&
      route.includes("servedWidth = width") &&
      route.includes("buildAttachmentEtag(attachment.storageKey, servedWidth)"),
    "",
  );

  // ── 4. 渲染层只加参数，不改原文 ───────────────────────────────
  const markdown = await readSource("src/lib/chat/markdown.tsx");
  check("正文渲染走 withBodyThumbWidth", markdown.includes("withBodyThumbWidth("), "");
  const compose = await readSource("src/lib/documents/compose.ts");
  const externalize = await readSource("src/lib/documents/image-externalize.ts");
  check(
    "定稿与派生路径不写 ?w=（原文保持无参数）",
    !compose.includes("?w=") && !externalize.includes("?w="),
    "",
  );

  // ── 5. 缩略图并发去重：inflight 在结束后清理 ───────────────────
  const thumbs = await readSource("src/lib/media/thumbs.ts");
  check(
    "同档位并发共享一次生成，完成后移除在途任务",
    thumbs.includes("inflight") &&
      thumbs.includes("inflight.get(key)") &&
      thumbs.includes("inflight.delete(key)"),
    "",
  );
}

await main();
