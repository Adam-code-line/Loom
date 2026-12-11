import { parseHTML } from "linkedom";

import { CONTENT_MAX_CHARS } from "@/lib/limits";
import { contentHash } from "@/lib/wiki/content-hash";
import { htmlToMarkdown } from "@/lib/wiki/markdown";

import { titleFromContent } from "./text";

/**
 * 邮件 → Inbox 的纯函数（docs/05-对话与Agent/外部内容投递入口方案.md §七）。
 *
 * 与 IMAP / 数据库完全解耦：worker 负责连接与落库，这里只做
 * 幂等键、自动回复判定、正文选择、远程图片中和与截断。
 */

export interface EmailHeaderInput {
  autoSubmitted?: string;
  autoResponseSuppress?: string;
  precedence?: string;
}

/**
 * 自动回复 / 自动转发过滤（防环）。
 *
 * `Auto-Submitted: no` 是唯一"不自动"的值；其余（auto-generated / auto-replied）
 * 一律跳过。`Precedence: bulk` 常见于 newsletter，属于正常用法，不拦。
 */
export function isAutoSubmitted(headers: EmailHeaderInput): boolean {
  const auto = headers.autoSubmitted?.trim().toLowerCase();
  if (auto && auto !== "no") return true;
  const suppress = headers.autoResponseSuppress?.trim().toLowerCase();
  if (suppress && suppress !== "no") return true;
  const precedence = headers.precedence?.trim().toLowerCase();
  return precedence === "auto_reply" || precedence === "junk";
}

/**
 * 幂等键：优先 Message-ID；缺失时回退 from + date + subject 哈希。
 * Message-ID 去尖括号并小写（大小写差异不该造成重复入库）。
 */
export function emailExternalId(
  messageId: string | null | undefined,
  fallback: { from?: string; date?: Date; subject?: string },
): string {
  const id = messageId?.trim().replace(/^<|>$/g, "");
  if (id) return `email:${contentHash(id.toLowerCase())}`;
  const parts = [
    fallback.from ?? "",
    fallback.date && !Number.isNaN(fallback.date.getTime())
      ? fallback.date.toISOString()
      : "",
    fallback.subject ?? "",
  ];
  return `email:${contentHash(parts.join("\n"))}`;
}

/**
 * 远程图片中和：把 `<img>` 换成纯文本占位。
 *
 * 邮件里的图片几乎都是 1×1 追踪像素或远程资源；转成链接仍会在阅读时
 * 触发请求。占位既保住"这里原本有图"的信息，也不泄露"用户打开了这封邮件"。
 */
export function neutralizeRemoteImages(html: string): string {
  // linkedom 对"片段"（没有 html/body 包裹）会解析出奇怪的结构，统一包一层再操作。
  const { document } = parseHTML(`<html><body>${html}</body></html>`);
  for (const img of document.querySelectorAll("img")) {
    const alt = (img.getAttribute("alt") ?? "").trim();
    img.replaceWith(document.createTextNode(alt ? `【图片：${alt}】` : "【图片】"));
  }
  return document.body?.innerHTML ?? html;
}

/** 正文选择：优先 text/plain；只有 HTML 时走现成的 turndown 管线。 */
export function emailBodyToMarkdown(input: {
  text?: string | null;
  html?: string | null;
}): string {
  const text = input.text?.trim();
  if (text) return text;
  const html = input.html?.trim();
  if (!html) return "";
  return htmlToMarkdown(neutralizeRemoteImages(html));
}

const TRUNCATE_NOTE = "\n\n> （邮件正文超过 512K 字符，已截断）";

/** 正文截断：保总长不超过上限，并在末尾注明（不静默丢内容）。 */
export function truncateEmailBody(
  markdown: string,
  budget = CONTENT_MAX_CHARS,
): { content: string; truncated: boolean } {
  if (markdown.length <= budget) return { content: markdown, truncated: false };
  const room = Math.max(0, budget - TRUNCATE_NOTE.length);
  const note = room > 0 ? TRUNCATE_NOTE : "";
  return { content: `${markdown.slice(0, room).trimEnd()}${note}`, truncated: true };
}

/** 正文首行的出处（与剪藏的来源行同口径，导出/分享自动带上）。 */
export function emailContentHeader(from: string | undefined, date: Date | undefined): string {
  const parts = ["邮件"];
  const sender = from?.trim();
  if (sender) parts.push(`来自 ${sender.slice(0, 120)}`);
  if (date && !Number.isNaN(date.getTime())) parts.push(date.toISOString().slice(0, 10));
  return `> ${parts.join(" · ")}`;
}

/** 标题：主题优先（压空白、截 60 字），没有主题时取正文首行。 */
export function emailTitle(subject: string | undefined, body: string): string {
  const trimmed = subject?.trim().replace(/\s+/g, " ");
  if (trimmed) return trimmed.slice(0, 60);
  return titleFromContent(body, "邮件");
}
