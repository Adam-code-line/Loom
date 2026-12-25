/**
 * 正文里的文档引用解析（纯函数，零 IO）。
 *
 * 从 `wiki/sources.ts` 抽出：主题页的「有效来源」= `sourceDocIds` ∪ 正文里的
 * `[doc_x]` 引用，这个口径要同时被覆盖判定、签收闸与体检消费；如果各处自己写
 * 正则，迟早漂移。`sources.ts` 保留原导出名（re-export），调用点不用改。
 */

/**
 * 正文里的文档引用：`doc_` + 6–16 位 base36。
 * 生成口径是 8 位（`createDoc` 的 `Math.random().toString(36).slice(2, 10)`），
 * 放宽下限兼容历史 / 手动补的 id；上限防止把超长串误吞。
 * 两侧加边界断言：不把 `idoc_xxx` / 17 位 id 的前 16 位当成引用（截断 id 只会污染候选）。
 * 代码围栏里的示例 id 也会被提取——由调用方的可见性校验兜底（不存在的直接丢弃）。
 */
const DOC_ID_REF = /(?<![a-z0-9_])doc_[a-z0-9]{6,16}(?![a-z0-9])/g;

/** 按出现顺序去重，提取正文里的 docId 引用。 */
export function extractDocIdRefs(content: string): string[] {
  return [...new Set(content.match(DOC_ID_REF) ?? [])];
}
