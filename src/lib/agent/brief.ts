/**
 * 《今日上下文》（每日简报）的判定口径——全项目唯一来源。
 *
 * 标题前缀是 Agent 提示词约定的产物名（今日上下文 YYYY-MM-DD）。之所以
 * 还要保留标题兜底：历史版本里后台语义生成会改写 docKind，把 brief 覆盖成
 * note/analysis，此时只有标题仍然可靠。判定逻辑集中在这里，今日页、调度去重、
 * 提案清理三处共用，避免各写一份 startsWith 慢慢漂移。
 */
export const BRIEF_TITLE_PREFIX = "今日上下文";

/** 一份文档是不是简报：显式类型优先，历史数据用标题前缀兜底。 */
export function isBriefDoc(doc: { docKind: string | null; title: string }): boolean {
  return doc.docKind === "brief" || doc.title.startsWith(BRIEF_TITLE_PREFIX);
}

/** 一条 new_doc 提案的 payload 是不是简报。 */
export function isBriefPayload(
  payload: { docKind?: string | null; title: string } | null,
): boolean {
  return Boolean(
    payload &&
      (payload.docKind === "brief" || payload.title.startsWith(BRIEF_TITLE_PREFIX)),
  );
}
