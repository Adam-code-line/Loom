import { readFileSync } from "node:fs";

import { attachmentUrl } from "@/lib/documents/attachments";
import {
  CLIP_IMAGE_CONCURRENCY,
  CLIP_IMAGE_MAX_BYTES,
  CLIP_IMAGE_MAX_COUNT,
  CLIP_IMAGE_TIMEOUT_MS,
  CLIP_IMAGE_TOTAL_BUDGET_MS,
  CLIP_IMAGE_TOTAL_MAX_BYTES,
} from "@/lib/limits";
import {
  CLIP_IMAGE_LIMITS,
  clipImageOriginalName,
  collectHtmlImageUrls,
  collectMarkdownImageUrls,
  localizeHtmlImagesWith,
  localizeImageUrlsWith,
  rewriteHtmlImages,
  rewriteMarkdownImages,
  type ClipImageDeps,
  type ClipImageLimits,
} from "@/lib/wiki/clip-images";

import { check } from "./_harness";

/**
 * 剪藏图片本地化（网页剪藏整体优化方案 §6.3 方案 A）。
 *
 * 纯逻辑直测：URL 收集/改写/限额/失败降级/去重/预算；IO 用注入依赖替代
 * （不触网、不写磁盘）。真实网络抓取与权限链路由手工验收 + 源码契约锁。
 */

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const TEXT = new TextEncoder().encode("not an image");

/* ── 1. URL 收集与改写 ─────────────────────────────────────── */

const HTML = [
  '<p>intro</p>',
  '<p><img src="https://a.example/one.png" alt="one"></p>',
  '<p><img src="https://a.example/one.png" alt="one again"></p>',
  '<p><img src="https://b.example/two.jpg?w=100" alt="two"></p>',
  '<p><img src="data:image/png;base64,AAAA" alt="inline"></p>',
  '<p><img src="/relative.png" alt="rel"></p>',
].join("");

const urls = collectHtmlImageUrls(HTML);
check("collect：只收 http(s)，过滤 data:/相对路径，并按出现顺序去重", urls.length === 2 && urls[0] === "https://a.example/one.png" && urls[1] === "https://b.example/two.jpg?w=100", JSON.stringify(urls));

const rewritten = rewriteHtmlImages(
  HTML,
  new Map([
    ["https://a.example/one.png", "/api/attachments/id-1"],
    ["https://b.example/two.jpg?w=100", "/api/attachments/id-2"],
  ]),
);
check(
  "rewrite：替换 http(s) 图片为附件路径，重复出现一起替换，data:/相对图保持原样",
  !rewritten.includes("https://a.example/one.png") &&
    (rewritten.match(/\/api\/attachments\/id-1/g) ?? []).length === 2 &&
    rewritten.includes("/api/attachments/id-2") &&
    rewritten.includes("data:image/png") &&
    rewritten.includes('src="/relative.png"'),
  rewritten,
);
check("rewrite：无映射时原样返回（不重建 DOM）", rewriteHtmlImages(HTML, new Map()) === HTML);

check(
  "originalName：取路径末段，去 query/hash、解码并去控制字符",
  clipImageOriginalName("https://cdn.example/a/%E5%9B%BE%E7%89%87.png?w=800#x") === "图片.png" &&
    clipImageOriginalName("https://cdn.example/") === "image" &&
    clipImageOriginalName("https://cdn.example/a.png") === "a.png",
);

/* ── 2. 限额常量 ───────────────────────────────────────────── */

check(
  "图片限额：单图 5MB / 每篇 20 张 / 总 15MB / 并发 2 / 单图 8s / 总预算 15s",
  CLIP_IMAGE_MAX_BYTES === 5 * 1024 * 1024 &&
    CLIP_IMAGE_MAX_COUNT === 20 &&
    CLIP_IMAGE_TOTAL_MAX_BYTES === 15 * 1024 * 1024 &&
    CLIP_IMAGE_CONCURRENCY === 2 &&
    CLIP_IMAGE_TIMEOUT_MS === 8_000 &&
    CLIP_IMAGE_TOTAL_BUDGET_MS === 15_000 &&
    CLIP_IMAGE_LIMITS.maxCount === 20,
);

/* ── 3. 本地化核心（注入依赖，不触网不落盘） ───────────────── */

const STRICT_LIMITS: ClipImageLimits = {
  maxCount: 20,
  maxImageBytes: 5 * 1024 * 1024,
  totalMaxBytes: 15 * 1024 * 1024,
  concurrency: 2,
  perImageTimeoutMs: 8_000,
  totalBudgetMs: 15_000,
};

function makeDeps(overrides: Partial<ClipImageDeps> = {}): ClipImageDeps {
  let seq = 0;
  return {
    download: async () => ({ ok: true, bytes: PNG }),
    store: async (_bytes, ext) => ({
      storageKey: `00000000-0000-0000-0000-00000000000${++seq}.${ext}`,
      sha256: "hash",
    }),
    newId: () => `id-${++seq}`,
    now: () => 1000,
    ...overrides,
  };
}

const twoImages = '<p><img src="https://a.example/1.png"></p><p><img src="https://a.example/2.png"></p>';

{
  const result = await localizeHtmlImagesWith(twoImages, makeDeps(), STRICT_LIMITS);
  check(
    "成功：两张图都本地化，HTML 换成 attachmentUrl，附件带魔数认定的 mime/size",
    result.changed &&
      result.attachments.length === 2 &&
      result.stats.localized === 2 &&
      result.stats.failed === 0 &&
      result.stats.skipped === 0 &&
      result.html.includes(attachmentUrl(result.attachments[0].id)) &&
      result.html.includes(attachmentUrl(result.attachments[1].id)) &&
      !result.html.includes("https://a.example/") &&
      result.attachments.every((a) => a.mime === "image/png" && a.size === PNG.byteLength),
    JSON.stringify({ stats: result.stats, html: result.html }),
  );
}

{
  const result = await localizeHtmlImagesWith(
    '<p><img src="https://a.example/1.png"></p><p><img src="https://a.example/1.png"></p>',
    makeDeps(),
    STRICT_LIMITS,
  );
  check(
    "同篇重复 URL 只下载一次、复用同一附件，两处 src 都改写",
    result.attachments.length === 1 &&
      result.stats.localized === 1 &&
      (result.html.match(/\/api\/attachments\//g) ?? []).length === 2,
    JSON.stringify(result),
  );
}

{
  const result = await localizeHtmlImagesWith(
    '<p><img src="https://a.example/1.png"></p>',
    makeDeps({
      download: async (url) =>
        url.includes("1.png")
          ? { ok: false, reason: "image_fetch_failed" }
          : { ok: true, bytes: PNG },
    }),
    STRICT_LIMITS,
  );
  check(
    "下载失败：保留原 URL 不失败整篇，failed 与原因计数正确",
    !result.changed &&
      result.attachments.length === 0 &&
      result.stats.failed === 1 &&
      result.stats.localized === 0 &&
      result.stats.reasons?.image_fetch_failed === 1 &&
      result.html.includes("https://a.example/1.png"),
    JSON.stringify(result.stats),
  );
}

{
  let stored = 0;
  const result = await localizeHtmlImagesWith(
    '<p><img src="https://a.example/fake.png"></p>',
    makeDeps({
      download: async () => ({ ok: true, bytes: TEXT }),
      store: async () => {
        stored += 1;
        return { storageKey: "should-not-happen.png", sha256: "hash" };
      },
    }),
    STRICT_LIMITS,
  );
  check(
    "非图片字节：魔数校验拒绝（不落盘），保留原 URL 并计 image_type_rejected",
    result.stats.failed === 1 &&
      result.stats.reasons?.image_type_rejected === 1 &&
      result.attachments.length === 0 &&
      stored === 0 &&
      !result.changed,
    JSON.stringify({ stats: result.stats, stored }),
  );
}

{
  const result = await localizeHtmlImagesWith(twoImages, makeDeps(), {
    ...STRICT_LIMITS,
    maxCount: 1,
  });
  check(
    "数量上限：只处理前 1 张，超出部分保留原链并计 skipped + image_skipped_limit",
    result.stats.localized === 1 &&
      result.stats.skipped === 1 &&
      result.stats.reasons?.image_skipped_limit === 1 &&
      result.html.includes("https://a.example/2.png") &&
      !result.html.includes("https://a.example/1.png"),
    JSON.stringify(result.stats),
  );
}

{
  const result = await localizeHtmlImagesWith(twoImages, makeDeps(), {
    ...STRICT_LIMITS,
    totalMaxBytes: PNG.byteLength,
  });
  check(
    "总字节上限：第一张占满预算后第二张跳过并保留原链",
    result.stats.localized === 1 &&
      result.stats.skipped === 1 &&
      result.stats.reasons?.image_skipped_limit === 1 &&
      result.html.includes("https://a.example/2.png"),
    JSON.stringify(result.stats),
  );
}

{
  const result = await localizeHtmlImagesWith(twoImages, makeDeps(), {
    ...STRICT_LIMITS,
    totalBudgetMs: 0,
  });
  check(
    "总时间预算耗尽：全部跳过回退原链，不发起下载",
    result.stats.skipped === 2 &&
      result.stats.localized === 0 &&
      result.stats.failed === 0 &&
      result.stats.reasons?.image_skipped_limit === 2 &&
      !result.changed,
    JSON.stringify(result.stats),
  );
}

{
  const result = await localizeHtmlImagesWith(
    '<p><img src="https://a.example/1.png"></p>',
    makeDeps({
      store: async () => {
        throw new Error("disk full");
      },
    }),
    STRICT_LIMITS,
  );
  check(
    "落盘失败：计 failed + image_store_failed，保留原 URL",
    result.stats.failed === 1 &&
      result.stats.reasons?.image_store_failed === 1 &&
      !result.changed &&
      result.html.includes("https://a.example/1.png"),
    JSON.stringify(result.stats),
  );
}

{
  const calls: number[] = [];
  const result = await localizeHtmlImagesWith(twoImages, makeDeps({
    download: async (_url, maxBytes, timeoutMs) => {
      calls.push(maxBytes, timeoutMs);
      return { ok: true, bytes: PNG };
    },
  }), STRICT_LIMITS);
  check(
    "下载参数：单张按 5MB 上限与 ≤8s 超时调用",
    calls.length === 4 && calls[0] === CLIP_IMAGE_MAX_BYTES && calls[1] <= 8_000 && result.attachments.length === 2,
    JSON.stringify(calls),
  );
}

/* ── 4. 源码契约：接线与清理路径 ───────────────────────────── */

const clipSrc = readFileSync("src/lib/wiki/clip.ts", "utf8");
const imageSrc = readFileSync("src/lib/wiki/clip-images.ts", "utf8");
const inboxRouteSrc = readFileSync("src/app/api/external/inbox/route.ts", "utf8");
const ingestSrc = readFileSync("src/lib/inbox/ingest.ts", "utf8");
const deleteSrc = readFileSync("src/lib/documents/delete.ts", "utf8");
const docRouteSrc = readFileSync("src/app/api/documents/[id]/route.ts", "utf8");
const navSrc = readFileSync("src/lib/wiki/index-navigation.ts", "utf8");
const uploadsSrc = readFileSync("src/app/api/uploads/route.ts", "utf8");
const extractSrc = readFileSync("extension/src/extract.ts", "utf8");
const configSrc = readFileSync("extension/src/config.ts", "utf8");
const backgroundSrc = readFileSync("extension/src/background.ts", "utf8");

check(
  "服务端剪藏与 inbox HTML 都接图片本地化，且在正文长度预检之后",
  clipSrc.includes("await localizeClipHtmlImages") &&
    clipSrc.indexOf("baseContent.length > CONTENT_MAX_CHARS") <
      clipSrc.indexOf("await localizeClipHtmlImages") &&
    inboxRouteSrc.includes("await localizeClipHtmlImages") &&
    inboxRouteSrc.includes("htmlToMarkdown(localized.html)"),
);
check(
  "inbox HTML 幂等预查在图片本地化之前（重复不重下图片）",
  inboxRouteSrc.includes("findExistingIngest") &&
    inboxRouteSrc.indexOf("await findExistingIngest") <
      inboxRouteSrc.indexOf("await localizeClipHtmlImages"),
);
check(
  "图片下载复用 safeFetch（SSRF 守卫不绕过）；显式移除 script/style 也在 markdown 层",
  imageSrc.includes("safeFetchBytes") &&
    imageSrc.includes("CLIP_MAX_REDIRECTS") &&
    imageSrc.includes("accept: \"image/png,image/jpeg,image/gif,image/webp,*/*;q=0.5\"") &&
    imageSrc.includes("validateImageUpload") &&
    imageSrc.includes("LOOM_CLIP_LOCALIZE_IMAGES"),
);
check(
  "剪藏 / inbox 建稿与附件同事务，失败或 P2002 清理暂存文件",
  clipSrc.includes("$transaction") &&
    clipSrc.includes("tx.documentAttachment.createMany") &&
    clipSrc.includes("discardStagedAttachments(staged)") &&
    ingestSrc.includes("$transaction") &&
    ingestSrc.includes("tx.documentAttachment.createMany") &&
    ingestSrc.includes("discardStagedAttachments(staged)"),
);
check(
  "删稿清理附件：单删走领域函数，索引撤销同事务删附件行，磁盘清理失败有事件",
  docRouteSrc.includes("deleteDocumentWithAttachments") &&
    deleteSrc.includes("tx.documentAttachment.deleteMany") &&
    deleteSrc.includes("cleanupAttachmentFiles") &&
    deleteSrc.includes("removeAttachment") &&
    navSrc.includes("tx.documentAttachment.deleteMany") &&
    navSrc.includes("cleanupAttachmentFiles") &&
    readFileSync("src/lib/observability.ts", "utf8").includes('"doc.delete"'),
);
check("上传失败回滚仍走 removeAttachment（既有路径不回归）", uploadsSrc.includes("removeAttachment(storageKey)"));
check(
  "扩展端：懒加载 data-src 归一 + 相对地址绝对化；postJson 有超时（覆盖服务端预算）",
  extractSrc.includes("data-src") &&
    extractSrc.includes("data-lazy-src") &&
    extractSrc.includes("new URL(src, document.baseURI)") &&
    configSrc.includes("AbortSignal.timeout(60_000)"),
);
check(
  "交互图提示：服务端主容器统计 + 扩展端可选 embeddedCount（校验 clamp）随 HTML 投递",
  clipSrc.includes("iframe, canvas, object, embed") &&
    clipSrc.includes("source.embeddedCount") &&
    inboxRouteSrc.includes("embeddedCount") &&
    inboxRouteSrc.includes("Math.min(99") &&
    inboxRouteSrc.includes("withClipProvenance(normalized, converted, undefined, embeddedCount)") &&
    extractSrc.includes("embeddedCount") &&
    backgroundSrc.includes("embeddedCount: extracted.embeddedCount") &&
    backgroundSrc.includes("Math.min(99"),
);

/* ── 9. 存量回填：markdown 层的收集 / 改写（db:relocalize-clip-images） ── */

const MARKDOWN = [
  "正文一段",
  "![图一](https://cdn.example/a.png)",
  "![图二](https://cdn.example/b.png?x=1&y=2 \"标题\")",
  "![重复](https://cdn.example/a.png)",
  "![站内](/api/attachments/abc)",
  "```md",
  "![示例](https://cdn.example/inside-fence.png)",
  "```",
].join("\n");

const mdUrls = collectMarkdownImageUrls(MARKDOWN);
check(
  "markdown 收集：只收围栏外的 http(s)，按出现顺序去重",
  mdUrls.length === 2 &&
    mdUrls[0] === "https://cdn.example/a.png" &&
    mdUrls[1] === "https://cdn.example/b.png?x=1&y=2",
  JSON.stringify(mdUrls),
);

const mdRewritten = rewriteMarkdownImages(
  MARKDOWN,
  new Map([
    ["https://cdn.example/a.png", "/api/attachments/img-a"],
    ["https://cdn.example/b.png?x=1&y=2", "/api/attachments/img-b"],
  ]),
);
check(
  "markdown 改写：命中换附件、同 URL 多处一起换、title 保留、围栏内不动",
  (mdRewritten.match(/\/api\/attachments\/img-a/g) ?? []).length === 2 &&
    mdRewritten.includes('![图二](/api/attachments/img-b "标题")') &&
    mdRewritten.includes("![示例](https://cdn.example/inside-fence.png)") &&
    mdRewritten.includes("![站内](/api/attachments/abc)"),
  mdRewritten,
);
check(
  "markdown 改写：无映射时原样返回（幂等）",
  rewriteMarkdownImages(MARKDOWN, new Map()) === MARKDOWN,
);

{
  const result = await localizeImageUrlsWith(
    ["https://cdn.example/a.png", "https://cdn.example/b.png"],
    makeDeps({
      download: async (url) =>
        url.endsWith("a.png") ? { ok: true, bytes: PNG } : { ok: false, reason: "image_fetch_failed" },
    }),
    STRICT_LIMITS,
  );
  check(
    "URL 级本地化：成功的进映射，失败的计入 failed（正文保留原 URL）",
    result.replacements.size === 1 &&
      result.replacements.get("https://cdn.example/a.png") ===
        attachmentUrl(result.attachments[0].id) &&
      result.stats.localized === 1 &&
      result.stats.failed === 1 &&
      result.stats.reasons?.image_fetch_failed === 1,
    JSON.stringify(result.stats),
  );
}
