/**
 * 文档阅读口径（Agent 工具与 MCP 出口共用）。
 *
 * 此前 `outlineOf` / `MAX_READ_CHARS` 住在 `lib/agent/tools.ts`，MCP 只读层为了
 * 两个通用函数反向 import 整个任务工具模块（含 prisma 与全部任务工具）。这里
 * 收口为文档领域的纯函数与常量，`agent/tools.ts` 与 `lib/mcp/tools.ts` 共同消费，
 * 阅读上限只定义一次。
 */

/** full 模式单次读取上限：长文分页，防止一次把预算烧在正文上。 */
export const MAX_READ_CHARS = 20_000;

/** 每任务最多完整读取的文档篇数（Agent 上下文治理配额；提示词与素材共用同一常量）。 */
export const MAX_FULL_READ_DOCS = 2;

/** 从 markdown 里提取标题结构（outline 模式；也是 verify 的纯函数入口）。 */
export function outlineOf(content: string): string {
  const lines = content.split("\n");
  const heads = lines
    .map((line, i) => ({ line: line.trim(), no: i + 1 }))
    .filter((h) => /^#{1,4}\s+/.test(h.line));
  if (heads.length === 0) {
    return "（没有标题结构：全文是一段连续内容，可用 mode=full 阅读）";
  }
  return heads.map((h) => `行 ${h.no}  ${h.line}`).join("\n");
}
