/**
 * 外部内容的统一大小口径。
 *
 * 放在纯模块里（不依赖 prisma），让离线解析（邮件）也能共用同一个上限；
 * `import-md.ts` 的 `IMPORT_FILE_MAX` 从这里取值，保持单一事实来源。
 */
export const CONTENT_MAX_CHARS = 512 * 1024;

/** 外部内容的标题上限（字符）：剪藏与通用投递统一用这一个值。 */
export const TITLE_MAX_CHARS = 60;
