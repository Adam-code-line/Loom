/**
 * 文本文件附件（对话输入栏「+ → 添加文件」）。
 *
 * 对话消息的附件通道只序列化 `MessageImage`（图片，见 `lib/extensions/types`），
 * 所以文本文件不进 `Message.attachments`，而是在发送那一刻把内容以围栏块
 * 附加到消息正文末尾：不改存储结构、不改 provider 组装，历史会话回看时
 * 文件内容仍然完整可见（对齐 `docs/05-对话与Agent/对话输入栏工具条方案.md` §5.2）。
 *
 * 只收文本类（扩展名白名单 + text/* MIME）；PDF / Office 明确拒绝，不做静默丢弃。
 */

/** 单个文本文件上限：200KB。再大就不适合塞进一条消息的正文。 */
export const MAX_TEXT_FILE_BYTES = 200 * 1024;

/** 单条消息最多附几个文件（与图片上限分开计数）。 */
export const MAX_FILES_PER_MESSAGE = 4;

/** 待发送的文本文件：内容已在客户端读成字符串，发送后释放。 */
export type PendingFile = {
  name: string;
  size: number;
  content: string;
};

const TEXT_EXTENSIONS = new Set([
  "txt",
  "md",
  "markdown",
  "mdx",
  "json",
  "jsonc",
  "csv",
  "tsv",
  "log",
  "yml",
  "yaml",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "py",
  "java",
  "kt",
  "go",
  "rs",
  "rb",
  "php",
  "sql",
  "sh",
  "bash",
  "ps1",
  "toml",
  "ini",
  "conf",
  "env",
]);

/** 文件选择器的 accept：扩展名 + text/*，覆盖常见文本与代码文件。 */
export const TEXT_FILE_ACCEPT = [
  ...[...TEXT_EXTENSIONS].map((ext) => `.${ext}`),
  "text/*",
  "application/json",
  "application/xml",
].join(",");

/** 是否是支持的文本文件：先看扩展名白名单，再看 MIME 兜底。 */
export function isTextFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";
  if (TEXT_EXTENSIONS.has(ext)) return true;
  return (
    file.type.startsWith("text/") ||
    file.type === "application/json" ||
    file.type === "application/xml"
  );
}

/** 人类可读的文件大小（chip 上的第二行）。 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const FENCE_LANG: Record<string, string> = {
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  json: "json",
  jsonc: "json",
  csv: "csv",
  tsv: "tsv",
  yml: "yaml",
  yaml: "yaml",
  xml: "xml",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  less: "less",
  js: "js",
  jsx: "jsx",
  mjs: "js",
  cjs: "js",
  ts: "ts",
  tsx: "tsx",
  py: "python",
  java: "java",
  kt: "kotlin",
  go: "go",
  rs: "rust",
  rb: "ruby",
  php: "php",
  sql: "sql",
  sh: "bash",
  bash: "bash",
  ps1: "powershell",
  toml: "toml",
  ini: "ini",
};

/** 按扩展名给围栏挑一个语言标记；未知就留空（普通代码围栏）。 */
export function languageForFile(name: string): string {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot + 1) : "";
  return FENCE_LANG[ext] ?? "";
}

/**
 * 把待发送文件拼进消息正文：用户文字在前，每个文件一个「标题 + 围栏块」。
 *
 * - 正文为空、只有文件时也返回非空内容（纯文件消息合法）；
 * - 统一换行、去掉文件末尾多余空白，避免围栏块里出现大片空行。
 */
export function appendFilesToMessage(
  text: string,
  files: PendingFile[],
): string {
  if (files.length === 0) return text;
  const blocks = files.map((file) => {
    const lang = languageForFile(file.name);
    const body = file.content.replace(/\r\n/g, "\n").replace(/\s+$/, "");
    return `【文件：${file.name}】\n\n\`\`\`${lang}\n${body}\n\`\`\``;
  });
  return [text.trim(), ...blocks].filter(Boolean).join("\n\n");
}

/**
 * 与 `appendFilesToMessage` 互逆的读取器：拆出附带的文本文件，并返回去掉
 * 文件围栏后的用户正文（右栏「来源」据此提取链接，不把文件内容里的 URL 当输入链接）。
 *
 * 格式由 `appendFilesToMessage` 独占定义，这里与它成对维护。
 */
export interface AttachedFileBlock {
  name: string;
  content: string;
}

const ATTACHED_FILE_BLOCK_RE = /【文件：([^\n】]+)】[ \t]*\n+\`\`\`[^\n]*\n([\s\S]*?)\n\`\`\`/g;

export function splitAttachedFiles(content: string): {
  prose: string;
  files: AttachedFileBlock[];
} {
  const files: AttachedFileBlock[] = [];
  const prose = content.replace(
    ATTACHED_FILE_BLOCK_RE,
    (_match, rawName: string, rawBody: string) => {
      files.push({ name: rawName.trim(), content: rawBody });
      return "";
    },
  );
  return { prose: prose.trim(), files };
}
