/**
 * 搜索摘要清洗与命中窗口（docs/04-知识区与Wiki/知识库左栏与搜索优化方案.md §四 P3）。
 *
 * 检索切片是「Markdown 原文按块合并」的结果（预算 1600 字符），直接把
 * `chunk.text` 渲染出来会出现整屏代码与 `#`、`|`、`---`。这里做两件事：
 * 1. 清洗成可读单行纯文本；
 * 2. 用查询 token 定位第一个命中词，截取前后窗口，避免摘要离题。
 *
 * 纯函数、无 IO，页面只负责取数与回退（summary → 占位）。
 */

import { uniqueTokens } from "@/lib/search/tokenize";

/** 去掉代码围栏、Markdown 标记与 HTML，压成单行纯文本。 */
function stripMarkup(text: string): string {
  return text
    // 整段代码围栏（连内容一起丢弃）：搜索源码关键词时它最占屏。
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    // 行内代码只留内容，去掉反引号。
    .replace(/`([^`]*)`/g, "$1")
    // 图片整段丢弃；链接保留文字、丢掉地址。
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    // HTML 标签。
    .replace(/<[^>]+>/g, " ")
    // 标题 / 列表 / 引用 / 分隔线标记。
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*-{3,}\s*$/gm, " ")
    // 表格分隔行（|---|:--:| 这类）整行丢弃，避免摘要里留下 `---`。
    .replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, " ")
    // 表格竖线与强调符号。
    .replace(/\|/g, " ")
    .replace(/[*_~]/g, "")
    // 压成单行。
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 生成搜索摘要：清洗 → 命中窗口 → 省略号。
 *
 * @param text 检索切片原文
 * @param query 用户查询（用其分词结果定位命中）
 * @param max 摘要最大长度（不含前后省略号）
 * @returns 清洗后为空时返回空串，由调用方回退到 summary / 占位
 */
export function buildSearchSnippet(text: string, query: string, max = 140): string {
  const plain = stripMarkup(text);
  if (!plain) return "";
  const limit = Math.max(20, max);
  if (plain.length <= limit) return plain;

  const lower = plain.toLowerCase();
  const tokens = uniqueTokens(query).sort((a, b) => b.length - a.length);
  let hit = -1;
  for (const token of tokens) {
    const index = lower.indexOf(token);
    if (index >= 0 && (hit < 0 || index < hit)) hit = index;
  }

  if (hit < 0) return `${plain.slice(0, limit)}…`;

  // 命中词放在窗口前 1/3 处，左右都留上下文。
  let start = Math.max(0, hit - Math.floor(limit / 3));
  let end = Math.min(plain.length, start + limit);
  if (end - start < limit) start = Math.max(0, end - limit);

  const prefix = start > 0 ? "…" : "";
  const suffix = end < plain.length ? "…" : "";
  return `${prefix}${plain.slice(start, end).trim()}${suffix}`;
}
