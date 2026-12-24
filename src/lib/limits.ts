/**
 * 外部内容的统一大小口径。
 *
 * 放在纯模块里（不依赖 prisma），让离线解析（邮件）也能共用同一个上限；
 * `import-md.ts` 的 `IMPORT_FILE_MAX` 从这里取值，保持单一事实来源。
 */
export const CONTENT_MAX_CHARS = 512 * 1024;

/** 外部内容的标题上限（字符）：剪藏与通用投递统一用这一个值。 */
export const TITLE_MAX_CHARS = 60;

/**
 * 网页剪藏抓取页上限（解压后字节）：独立于正文入库上限，只用于防内存/流量放大。
 * 现代 SSR 页面（RSC 载荷 / base64 字体 / 内联 iframe）原始体积可达数 MB，正文却很小。
 * `Content-Length` 是压缩后的线路字节，只作快速失败提示；真实判定按解压后字节流累计。
 */
export const CLIP_HTML_MAX_BYTES = 5 * 1024 * 1024;

/** `/api/external/inbox` 的 `contentFormat: "html"` 输入上限（字符）；最终入库仍用 `CONTENT_MAX_CHARS`。 */
export const INBOX_HTML_MAX_CHARS = 2 * 1024 * 1024;

/**
 * 文件入库（PDF / Word / HTML / 文本，批 4 A5）的原始文件字节上限。
 * 独立于正文上限：解析前的二进制体积与解析后的字符数不是一回事
 * （PDF 有大量结构 / 字体数据），最终正文仍按 `CONTENT_MAX_CHARS` 判定。
 */
export const INGEST_FILE_MAX_BYTES = 20 * 1024 * 1024;

/** 剪藏图片本地化上限：单图 5MB（复用附件魔数白名单），每篇最多 20 张、总字节 15MB。 */
export const CLIP_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const CLIP_IMAGE_TOTAL_MAX_BYTES = 15 * 1024 * 1024;
export const CLIP_IMAGE_MAX_COUNT = 20;
export const CLIP_IMAGE_CONCURRENCY = 2;
/** 单图超时 8s；整次图片本地化总预算 15s，超时后剩余图片一律回退原链。 */
export const CLIP_IMAGE_TIMEOUT_MS = 8_000;
export const CLIP_IMAGE_TOTAL_BUDGET_MS = 15_000;
