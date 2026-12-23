/**
 * 简报（《今日上下文》）的提案载荷判定。
 *
 * 文档层判定统一在 `@/lib/documents/taxonomy`；这里只把 payload 适配成
 * 文档形态，保证「提案」与「文档」永远不会用两套简报规则。
 *
 * 两种形态同源派生（与 taxonomy 的 SQL / 内存双形态同一做法）：
 *   - 已加载 payload：`isBriefPayload`（内存判定）；
 *   - SQL 取数：`briefPayloadWhere`（主流程审查 M8——`take` 后的遍历
 *     不能当全集，判定必须下沉到 where）。
 */
import type { Prisma } from "@prisma/client";

import { BRIEF_TAG, BRIEF_TITLE_PREFIX, isBriefDoc } from "@/lib/documents/taxonomy";

export function isBriefPayload(
  payload: { docKind?: string | null; title: string } | null,
): boolean {
  return Boolean(
    payload &&
      isBriefDoc({ docKind: payload.docKind ?? null, title: payload.title }),
  );
}

/** `JSON.stringify` 落库后的片段：docKind / 标题前缀 / 约定标签，与 isBriefDoc 同源常量。 */
const DOC_KIND_NEEDLE = `"docKind":"brief"`;
// 标题是**前缀**语义：故意不带结尾引号，`今日上下文 2026-12-14` 才能命中。
const TITLE_NEEDLE = `"title":${JSON.stringify(BRIEF_TITLE_PREFIX).slice(0, -1)}`;
const TAG_NEEDLE = JSON.stringify(BRIEF_TAG);

/**
 * 提案 payload 的 SQL 简报谓词（M8）。
 *
 * `AgentProposal.payload` 是 `JSON.stringify` 后的字符串列，用片段匹配把
 * 「今日是否已有简报」的判定下沉到 where，不再 `take` 后遍历。
 * 片段匹配是 `isBriefPayload` 的超集（正文恰好含同串会多命中）——
 * 误判方向只会少发一份简报，不会多发，保守即可。
 */
export function briefPayloadWhere(): Prisma.AgentProposalWhereInput {
  return {
    OR: [
      { payload: { contains: DOC_KIND_NEEDLE } },
      { payload: { contains: TITLE_NEEDLE } },
      { payload: { contains: TAG_NEEDLE } },
    ],
  };
}
