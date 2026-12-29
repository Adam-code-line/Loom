import { splitAttachedFiles } from "./file-attachments";
import { normalizeDocRefs, type ChatDocRefMode } from "./doc-refs";
import { messageImageSrc } from "@/lib/media/message-image";
import type { ChatMessage } from "./types";

/**
 * 从当前对话的用户消息里派生「来源」：上传图片 / 文本文件 / 输入链接。
 *
 * 只读用户主动提供的内容（`role === "user"`），不把 AI 回答里出现的 URL 当来源；
 * 纯函数、不碰 DOM / prisma，服务端与客户端都能复用，便于直接单测。
 */

export type ConversationSource =
  | {
      kind: "image";
      id: string;
      messageId: string;
      mimeType: string;
      /** 渲染 URL：站内附件走 `/api/attachments/<id>`，历史数据是 data URL。 */
      src: string;
      createdAt: number;
    }
  | {
      kind: "file";
      id: string;
      messageId: string;
      name: string;
      size: number;
      createdAt: number;
    }
  | {
      kind: "link";
      id: string;
      messageId: string;
      url: string;
      host: string;
      createdAt: number;
    }
  | {
      kind: "doc";
      id: string;
      messageId: string;
      docId: string;
      title: string;
      mode: ChatDocRefMode;
      createdAt: number;
    };

/** 常见 URL 尾标点：句末标点与中文右括号不应粘进链接。 */
const TRAILING_URL_PUNCT_RE = /[.,;:!?，。；：！？、)）\]】》]+$/;

/** 用户正文里可能混着代码围栏 / 行内代码：抽取链接前先剥掉，避免把示例 URL 当来源。 */
function stripCodeForLinks(prose: string): string {
  return prose
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`\n]*`/g, " ");
}

/** RFC 3986 的 URL 字符集：遇到中文 / 中文标点立即截断，不把后续正文粘进链接。 */
const URL_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%\[\]]+/gi;

function extractLinks(prose: string): string[] {
  const matches = stripCodeForLinks(prose).match(URL_PATTERN) ?? [];
  const out: string[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(TRAILING_URL_PUNCT_RE, "");
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      out.push(cleaned);
    } catch {
      // 不合法 / 截断的 URL 直接跳过，不展示坏链接。
    }
  }
  return out;
}

/** UTF-8 字节数（用于文件大小展示；不依赖 TextEncoder，测试与浏览器都稳定）。 */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/** 输入消息数组（任意顺序）→ 按出现顺序去重的来源列表。 */
export function extractConversationSources(
  messages: readonly Pick<
    ChatMessage,
    "id" | "role" | "content" | "images" | "docRefs" | "createdAt"
  >[],
): ConversationSource[] {
  const out: ConversationSource[] = [];
  const seenLinks = new Set<string>();
  const seenDocs = new Set<string>();

  for (const message of messages) {
    if (message.role !== "user") continue;

    for (const ref of normalizeDocRefs(message.docRefs)) {
      if (seenDocs.has(ref.id)) continue;
      seenDocs.add(ref.id);
      out.push({
        kind: "doc",
        id: `doc:${ref.id}`,
        messageId: message.id,
        docId: ref.id,
        title: ref.title,
        mode: ref.mode,
        createdAt: message.createdAt,
      });
    }

    (message.images ?? []).forEach((image, index) => {
      out.push({
        kind: "image",
        id: `${message.id}:image:${index}`,
        messageId: message.id,
        mimeType: image.mimeType,
        src: messageImageSrc(image),
        createdAt: message.createdAt,
      });
    });

    const { prose, files } = splitAttachedFiles(message.content ?? "");
    files.forEach((file, index) => {
      out.push({
        kind: "file",
        id: `${message.id}:file:${index}`,
        messageId: message.id,
        name: file.name,
        size: utf8ByteLength(file.content),
        createdAt: message.createdAt,
      });
    });

    for (const url of extractLinks(prose)) {
      if (seenLinks.has(url)) continue;
      seenLinks.add(url);
      out.push({
        kind: "link",
        id: `link:${url}`,
        messageId: message.id,
        url,
        host: new URL(url).host,
        createdAt: message.createdAt,
      });
    }
  }

  return out;
}
