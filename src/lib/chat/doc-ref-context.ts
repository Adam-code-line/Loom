import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";

import {
  normalizeDocRefs,
  renderDocRefContext,
  type ChatDocRef,
  type DocRefInjectDoc,
} from "./doc-refs";

/**
 * 文档引用的服务端取数（/api/chat 专用，不进客户端 bundle）。
 *
 * 可见性：引用 id 来自客户端，必须过 `docVisibleWhere`——"无权 = 不存在"，
 * 不可见文档既不入提示词也不在其间泄漏标题。取不到的在 skipped 里计数，
 * 调用方打事件。
 */

export interface DocRefInjection {
  text: string;
  /** 工具网关拒绝 tools 时用来降级的整篇文本（仅 reference 文档，null = 无需降级）。 */
  fallbackText: string | null;
  requested: number;
  injectedFull: number;
  injectedReference: number;
  skipped: number;
  docIds: string[];
}

export async function loadDocRefContext(
  refsInput: readonly ChatDocRef[],
  ownerId: string,
  supportsTools: boolean,
): Promise<DocRefInjection | null> {
  const refs = normalizeDocRefs(refsInput);
  if (refs.length === 0) return null;

  const vis = await loadVisibility(ownerId);
  const rows = await prisma.document.findMany({
    where: { AND: [{ id: { in: refs.map((ref) => ref.id) } }, docVisibleWhere(vis)] },
    select: { id: true, title: true, summary: true, content: true, inbox: true },
  });
  const byId = new Map<string, DocRefInjectDoc>(rows.map((row) => [row.id, row]));
  const entries = refs.flatMap((ref) => {
    const doc = byId.get(ref.id);
    return doc ? [{ ref, doc }] : [];
  });
  const skipped = refs.length - entries.length;
  if (entries.length === 0) {
    return {
      text: "",
      fallbackText: null,
      requested: refs.length,
      injectedFull: 0,
      injectedReference: 0,
      skipped,
      docIds: [],
    };
  }

  const primary = renderDocRefContext(entries, { supportsTools });

  // 网关拒绝 tools 时（声明支持但实际不认工具），reference 文档退回整篇注入；
  // 只为 reference 文档生成，避免已全文注入的文档被重复塞一遍。
  let fallbackText: string | null = null;
  if (supportsTools) {
    const referenceEntries = entries.filter(
      (entry) => entry.ref.mode === "reference" && !entry.doc.inbox,
    );
    if (referenceEntries.length > 0) {
      const fallback = renderDocRefContext(
        referenceEntries.map((entry) => ({
          ref: { ...entry.ref, mode: "full" as const },
          doc: entry.doc,
        })),
        { supportsTools: false },
      );
      fallbackText = fallback.text;
    }
  }

  return {
    text: primary.text,
    fallbackText,
    requested: refs.length,
    injectedFull: primary.injectedFull,
    injectedReference: primary.injectedReference,
    skipped,
    docIds: entries.map((entry) => entry.doc.id),
  };
}
