import type { MessageImage } from "@/lib/extensions/types";

/**
 * 「用户贴图 → 文档」的序列化约定。
 *
 * 消息里用户发的图片（输入栏贴图 / 画板浮层「发给 AI」导出的 PNG）存在
 * `Message.attachments`，与 `content` 分离。而文档按决策 #3「定稿即断开」
 * 以 `Document.content` 为**唯一事实源**，所以定稿时要把图片本体搬进 content：
 * 一张图一行 markdown image。P1 起消息图片落库即外置，这里优先写附件 URL；
 * 历史消息仍是 data URL，内联保留（文档自包含，分享快照 / 版本 / 导出自动带上）。
 * 文档行建立后由 `linkMessageImagesToDocument` 把附件归属到本篇（进画廊）。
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
 * 优先写站内附件 URL（P1 起消息图片落库即外置）：文档外置化路径因此不再需要
 * 把 base64 搬一遍；历史消息仍是 data URL，走回退分支。
 *
 * 损坏的 / 不在白名单里的 dataUrl 与空引用直接跳过：定稿不能因为一条坏附件整个失败，
 * 也不让任意协议（尤其 `data:image/svg+xml`）借文档的 img 渲染器进页面。
 * 编号用过滤后的下标，保证「用户附图 1、2、3」连续。
 */
export function inlineImageLines(
  images: readonly MessageImage[] | undefined,
  label = "用户附图",
): string[] {
  if (!images || images.length === 0) return [];
  const lines: string[] = [];
  let index = 0;
  for (const image of images) {
    if (!image) continue;
    const attachmentId =
      typeof image.attachmentId === "string" ? image.attachmentId : "";
    const dataUrl =
      typeof image.dataUrl === "string" && isInlineImageDataUrl(image.dataUrl)
        ? image.dataUrl
        : "";
    if (!attachmentId && !dataUrl) continue;
    index += 1;
    const url = attachmentId ? `/api/attachments/${attachmentId}` : dataUrl;
    lines.push(`![${label} ${index}](${url})`);
  }
  return lines;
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
