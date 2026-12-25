import { prisma } from "@/lib/db";
import { recordTrace } from "@/lib/dev/trace";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import {
  COMPILED_DOC_KINDS,
  mergedDocWhere,
  PROFILE_DOC_KIND,
  TOPIC_DOC_KIND,
} from "@/lib/documents/taxonomy";
import { parseTags } from "@/lib/documents/tags";

import { renderContextPack, contextPackBudgetChars } from "./pack-render";
import { searchDocumentIds } from "./recall";

/**
 * 上下文包（Context Pack，docs/03-文档系统与协作/上下文系统设计.md §5.1）—— 组包入口（IO 层）。
 *
 * 不把检索结果裸塞 system prompt，而是组装成一个结构化文本节：文档级元数据
 * 先行（标题/类型/标签/摘要——最便宜、信息密度最高），命中片段按相似度补在
 * 后（chunk 原文，最多 2 段/篇），溯源标记（docId + 标题）让模型可以引用
 * "来自《xxx》"，也是 source 块的数据源。
 *
 * 裁剪（L2）与渲染是纯函数，见 `pack-render.ts`（独立成文件是为了 verify
 * 不拉进数据库依赖）。预算按字符算（中文 ≈2 字符/token 的保守换算，
 * 默认 4500 字符 ≈ 3K token），`CONTEXT_PACK_MAX_CHARS` 可调。
 *
 * 只在服务端调用（/api/chat）：检索带可见性谓词（团队协作方案 §四——
 * 共享后"我的 + 共享给我的"全集内注入，**别人的私有片段绝不能进对话**），
 * 不进客户端缓存结构（§八-6）。
 *
 * R1 收口：从 `lib/chat/context-pack.ts` 搬入（只搬不改）——组包是检索链的最后一环，
 * 与召回 / 融合 / 向量存取同目录，A3（引用到片段）只需在这里加 chunk 证据。
 */

export { renderContextPack, contextPackBudgetChars } from "./pack-render";
export type { ContextPack, ContextPackCitation, PackSource } from "./pack-render";

/** 最多注入几篇文档：单人规模下前三篇几乎总是全部相关性的来源。 */
const MAX_DOCS = 3;

/** 编译知识层最多注入几篇（P2-2：`WIKI_MAX_DOCS` 可调，默认 2）。 */
function wikiMaxDocs(): number {
  const raw = Number(process.env.WIKI_MAX_DOCS);
  if (!Number.isFinite(raw)) return 2;
  return Math.min(4, Math.max(1, Math.floor(raw)));
}

/**
 * 主题页规模阈值（P2-2）：超过后改为「索引页 → 主题页」两级导航。
 * 默认 120；设 0 关闭该策略（保持原检索顺序）。
 */
function wikiNavThreshold(): number {
  const raw = Number(process.env.WIKI_NAV_THRESHOLD);
  if (!Number.isFinite(raw)) return 120;
  return Math.max(0, Math.floor(raw));
}

/**
 * 组包入口：查询文本 + 用户 → 混合检索 → 文档行取数 → 渲染。
 *
 * 三级注入（智库实施方案 任务 0.2，LLM Wiki 的"零检索查询"短路径）：
 * ① 编译知识层——先在 docKind ∈ {index, synthesis} 里检索，命中即置顶并标「编译知识」
 *   （已整理的页直接可用，不用模型再从片段里拼）；② 原始层——普通文档检索照旧，
 *   已被①选中的文档不再重复进入（避免同一篇既当主题页又当原始文档）。
 * ①没命中时行为与改造前完全一致（回归红线，有测试锁）。
 *
 * 检索失败 / 空结果都返回 { text: null }——L0 闸门，调用方据此跳过注入。
 * 可见性过滤双保险：检索路带可见性 SQL 谓词（visibility 取代 ownerId），
 * 取文档行再用 Prisma 谓词过滤一次——检索层的 SQL 与这里的查询是两条路径，
 * 不共用 WHERE，各自都带完整谓词（§4.2：谓词进查询，禁止先查后判）。
 */
export async function buildContextPack(
  query: string,
  ownerId: string,
  options?: { maxChars?: number },
): Promise<import("./pack-render").ContextPack> {
  const vis = await loadVisibility(ownerId);

  const wikiLimit = wikiMaxDocs();

  // ---- ① 编译知识层：docKind IN (index, synthesis) 里的混合检索 ----
  // P2-2：主题页规模超过阈值时，先取索引页作为目录导航，再取主题页；
  // 默认阈值 120，`WIKI_NAV_THRESHOLD=0` 可关闭（行为与旧版一致）。
  let indexIds: string[] = [];
  let wikiKinds: string[] = [...COMPILED_DOC_KINDS];
  const navThreshold = wikiNavThreshold();
  if (navThreshold > 0) {
    const topicCount = await prisma.document.count({
      where: {
        inbox: false,
        docKind: TOPIC_DOC_KIND,
        ...mergedDocWhere(),
        ...docVisibleWhere(vis),
      },
    });
    if (topicCount > navThreshold) {
      const indexSearch = await searchDocumentIds(
        query,
        { visibility: vis, inbox: false, docKindIn: ["index"] },
        { skip: 0, take: 1, sort: "relevance" },
      );
      indexIds = indexSearch.ids.slice(0, 1);
      wikiKinds = ["synthesis"];
    }
  }

  const wikiSearch = await searchDocumentIds(
    query,
    { visibility: vis, inbox: false, docKindIn: wikiKinds },
    { skip: 0, take: wikiLimit, sort: "relevance" },
  );
  const wikiIds = [...new Set([...indexIds, ...wikiSearch.ids])].slice(
    0,
    wikiLimit + indexIds.length,
  );

  // ---- ② 原始层：普通检索，排除已被①选中的文档 ----
  // 画像页（A7）走专属注入小节，不进知识素材：否则同一份偏好既在画像节又当引用来源。
  const search = await searchDocumentIds(
    query,
    { visibility: vis, inbox: false, docKindNotIn: [PROFILE_DOC_KIND] },
    { skip: 0, take: 10, sort: "relevance" },
  );
  const rawIds = search.ids.filter((id) => !wikiIds.includes(id)).slice(0, MAX_DOCS);
  const mode: "hybrid" | "lexical" =
    Object.keys(wikiSearch.chunks ?? {}).length > 0 || Object.keys(search.chunks ?? {}).length > 0
      ? "hybrid"
      : "lexical";
  if (wikiIds.length === 0 && rawIds.length === 0) {
    return { text: null, docIds: [], chars: 0, droppedChunks: 0, droppedDocs: 0, mode, citations: [] };
  }

  const docIds = [...wikiIds, ...rawIds];
  const docs = await prisma.document.findMany({
    where: { id: { in: docIds }, inbox: false, ...docVisibleWhere(vis) },
    select: { id: true, title: true, docKind: true, tags: true, summary: true, content: true },
  });
  if (docs.length === 0) {
    return { text: null, docIds: [], chars: 0, droppedChunks: 0, droppedDocs: 0, mode, citations: [] };
  }

  // 保持检索给出的相关度顺序（findMany 不保证顺序）；编译知识层置顶。
  const byId = new Map(docs.map((d) => [d.id, d]));
  const wikiSet = new Set(wikiIds);
  // P2-1：只给 top1 编译页整页，其余仍是片段——预算与"整页综合"之间的折中。
  const fullPageId = wikiIds.find((id) => byId.has(id));
  const sources = docIds
    .filter((id) => byId.has(id))
    .map((id) => {
      const doc = byId.get(id)!;
      return {
        docId: doc.id,
        title: doc.title || "无标题",
        docKind: doc.docKind,
        tags: parseTags(doc.tags),
        summary: doc.summary,
        chunks: ((wikiSet.has(id) ? wikiSearch.chunks : search.chunks)?.[id] ?? []).map(
          (c) => ({ seq: c.seq, text: c.text }),
        ),
        wiki: wikiSet.has(id),
        full: id === fullPageId ? doc.content : undefined,
      };
    });

  const pack = renderContextPack(sources, options?.maxChars ?? contextPackBudgetChars());
  // 开发期 trace（批 6）：只记形状，不记正文；生产环境为空操作。
  recordTrace({
    kind: "retrieval",
    query: query.slice(0, 80),
    mode,
    pages: wikiIds.length,
    rawDocs: rawIds.length,
    chars: pack.chars,
    droppedChunks: pack.droppedChunks,
    droppedDocs: pack.droppedDocs,
    docIds: docIds.slice(0, 20),
  });
  return { ...pack, mode };
}
