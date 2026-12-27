import type { MessageImage } from "@/lib/extensions/types";

/**
 * 「用户贴图 → 文档」的序列化约定。
 *
 * 消息里用户发的图片（输入栏贴图 / 画板浮层「发给 AI」导出的 PNG）存在
 * `Message.attachments`，与 `content` 分离。而文档按决策 #3「定稿即断开」
 * 以 `Document.content` 为**唯一事实源**，所以定稿时要把图片本体搬进 content：
 * 一张图一行 markdown image，data URL 内联——文档自包含，分享快照、版本、
 * 导出（原样下发 content）全都自动带上，不需要给 Document 加字段或做迁移。
 *
 * 代价是 content 里出现大段 base64（单图上限 2MB）。因此**所有派生路径**
 * （检索列、AI 摘要、切片嵌入、blocks 索引）都必须先过 `stripInlineImages`，
 * 不能把 base64 送去分词或喂给模型。纯函数，服务端与渲染层共用。
 */

/** 只放行站内实际会产生的位图 data URL：SVG 可内嵌脚本，不能进文档。 */
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

/**
 * 匹配一节 markdown 图片（含被 `> ` 引用前缀包住的情形，替换只吃图片本身）。
 * P2 起定稿图会外置成 `/api/attachments/<id>`，所以这里匹配**任意图片 URL**：
 * 派生路径对"内联 base64"与"附件 URL"必须给出同一个占位，否则外置化
 * 会让同一篇文档的检索 / 摘要口径悄悄变化。
 */
const INLINE_IMAGE_MD_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;

/** 这个 URL 是不是我们自己写进文档的「内联附图」（渲染层据此放行 urlTransform）。 */
export function isInlineImageDataUrl(url: string): boolean {
  return DATA_IMAGE_RE.test(url);
}

/**
 * 图片数组 → markdown 图片行（一张一行）。
 *
 * 损坏的 / 不在白名单里的 dataUrl 直接跳过：定稿不能因为一条坏附件整个失败，
 * 也不让任意协议（尤其 `data:image/svg+xml`）借文档的 img 渲染器进页面。
 * 编号用过滤后的下标，保证「用户附图 1、2、3」连续。
 */
export function inlineImageLines(
  images: readonly MessageImage[] | undefined,
  label = "用户附图",
): string[] {
  if (!images || images.length === 0) return [];
  return images
    .filter((img) => typeof img?.dataUrl === "string" && isInlineImageDataUrl(img.dataUrl))
    .map((img, i) => `![${label} ${i + 1}](${img.dataUrl})`);
}

/**
 * 派生路径用：把图片（内联 base64 **或** 外置后的附件 URL）换成一句人话。
 *
 * 用在 `buildSearchText` / `buildSemanticsPrompt` / `chunkDocument` /
 * `deriveDocumentBlocks` 之前——这些地方要么按词切分、要么发给模型，
 * 几 MB 的 base64 与附件 URL 都没有语义（还会污染检索 token）；content 原文不动。
 */
export function stripInlineImages(content: string): string {
  return content.replace(INLINE_IMAGE_MD_RE, (_match, alt: string) => `（附图：${alt}）`);
}
