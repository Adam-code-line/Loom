/**
 * 入库文本的纯函数（不依赖 prisma，可被单测与邮件 worker 直接引用）。
 */
import { TITLE_MAX_CHARS } from "@/lib/limits";

/** 标题回退：正文第一个非空行，去掉 heading/列表前缀。 */
export function titleFromContent(content: string, fallback = "外部内容"): string {
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const plain = trimmed.replace(/^#{1,6}\s+/, "").replace(/^[-*+]\s+/, "").trim();
    if (plain) return plain.slice(0, TITLE_MAX_CHARS);
  }
  return fallback;
}
