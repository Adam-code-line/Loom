/**
 * 提案 payload 的简报判定。
 *
 * 文档层判定统一在 `@/lib/documents/taxonomy`；这里只把 payload 适配成
 * 文档形态，保证「提案」与「文档」永远不会用两套简报规则。
 */
import { isBriefDoc } from "@/lib/documents/taxonomy";

export function isBriefPayload(
  payload: { docKind?: string | null; title: string } | null,
): boolean {
  return Boolean(
    payload &&
      isBriefDoc({ docKind: payload.docKind ?? null, title: payload.title }),
  );
}
