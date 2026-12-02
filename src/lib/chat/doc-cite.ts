/**
 * 「引用文档提问」的草稿构造（文档侧栏 → 输入框）。
 *
 * 草稿是替用户拟好的话：引用语义 + 引用内容 + 留白的问题位，
 * 发不发、问题写什么都还是用户说了算（与块追问的 draft 同一产品语义）。
 *
 * 引用内容有两种形态：
 *   - 普通段落 → markdown 引用块（> 前缀），视觉上明确是"引文"；
 *   - 含围栏的块（代码/图表等）→ 原文整段放进来：引用块里嵌围栏
 *     不是合法 markdown，直接放原文既保真又好读。
 */
export function buildDocCiteDraft(title: string, blockText?: string): string {
  const t = title.trim() || "未命名文档";
  const body = (blockText ?? "").trim();
  if (!body) {
    return `请结合文档《${t}》回答我的问题：`;
  }
  if (body.includes("```")) {
    return `请结合文档《${t}》中的这段内容回答：\n\n${body}\n\n我的问题：`;
  }
  const quoted = body
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `请结合文档《${t}》中的这段内容回答：\n\n${quoted}\n\n我的问题：`;
}
