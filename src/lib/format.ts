/**
 * 时间格式化。
 *
 * 列表页只需要"刚刚 / 3 分钟前 / 昨天"这种粒度——精确到秒对用户没有意义，
 * 反而让卡片上的信息更嘈杂。超过一周才退回具体日期。
 */

export function formatRelativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;

  return new Date(timestamp).toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

/** 头像位文案：中文取前两字，邮箱取首字母——评论卡片与在线头像共用。 */
export function formatInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  if (trimmed.includes("@")) return trimmed.slice(0, 1).toUpperCase();
  return trimmed.slice(0, 2).toUpperCase();
}

/**
 * 去掉 Markdown 标记，得到一段适合放进卡片摘要的纯文本。
 * 不做完整解析——列表摘要只需要"看起来是干净的文字"。
 */
export function markdownToPlainText(markdown: string, max = 120): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, " [代码块] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_>~|-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > max ? `${plain.slice(0, max)}…` : plain;
}
