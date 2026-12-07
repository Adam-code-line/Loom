import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { COMPILED_DOC_KINDS } from "@/lib/documents/constants";
import { searchDocumentIds } from "@/lib/documents/search";

import { renderContextPack, contextPackBudgetChars } from "./context-pack-render";

/**
 * 上下文包（Context Pack，docs/上下文系统设计.md §5.1）—— 组包入口（IO 层）。
 *
 * 不把检索结果裸塞 system prompt，而是组装成一个结构化文本节：文档级元数据
 * 先行（标题/类型/标签/摘要——最便宜、信息密度最高），命中片段按相似度补在
 * 后（chunk 原文，最多 2 段/篇），溯源标记（docId + 标题）让模型可以引用
 * "来自《xxx》"，也是 source 块的数据源。
 *
 * 裁剪（L2）与渲染是纯函数，见 `context-pack-render.ts`（独立成文件是
 * 为了 verify 不拉进数据库依赖）。预算按字符算（中文 ≈2 字符/token 的
 * 保守换算，默认 4500 字符 ≈ 3K token），`CONTEXT_PACK_MAX_CHARS` 可调。
 *
 * 只在服务端调用（/api/chat）：检索带可见性谓词（团队协作方案 §四——
 * 共享后"我的 + 共享给我的"全集内注入，**别人的私有片段绝不能进对话**），
 * 不进客户端缓存结构（§八-6）。
 */

export { renderContextPack, contextPackBudgetChars } from "./context-pack-render";
export type { ContextPack, ContextPackCitation, PackSource } from "./context-pack-render";

/** 最多注入几篇文档：单人规模下前三篇几乎总是全部相关性的来源。 */
const MAX_DOCS = 3;
/** 编译知识层（主题页/索引页）最多注入几篇：它们是整页浓缩，2 篇已经够定调。 */
const WIKI_MAX_DOCS = 2;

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
): Promise<import("./context-pack-render").ContextPack> {
  const vis = await loadVisibility(ownerId);

  // ---- ① 编译知识层：docKind IN (index, synthesis) 里的混合检索 ----
  const wikiSearch = await searchDocumentIds(
    query,
    { visibility: vis, inbox: false, docKindIn: [...COMPILED_DOC_KINDS] },
    { skip: 0, take: WIKI_MAX_DOCS, sort: "relevance" },
  );
  const wikiIds = wikiSearch.ids.slice(0, WIKI_MAX_DOCS);

  // ---- ② 原始层：普通检索，排除已被①选中的文档 ----
  const search = await searchDocumentIds(
    query,
    { visibility: vis, inbox: false },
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
    select: { id: true, title: true, docKind: true, aiTags: true, summary: true },
  });
  if (docs.length === 0) {
    return { text: null, docIds: [], chars: 0, droppedChunks: 0, droppedDocs: 0, mode, citations: [] };
  }

  // 保持检索给出的相关度顺序（findMany 不保证顺序）；编译知识层置顶。
  const byId = new Map(docs.map((d) => [d.id, d]));
  const wikiSet = new Set(wikiIds);
  const sources = docIds
    .filter((id) => byId.has(id))
    .map((id) => {
      const doc = byId.get(id)!;
      return {
        docId: doc.id,
        title: doc.title || "无标题",
        docKind: doc.docKind,
        tags: Array.isArray(doc.aiTags) ? doc.aiTags : [],
        summary: doc.summary,
        chunks: ((wikiSet.has(id) ? wikiSearch.chunks : search.chunks)?.[id] ?? []).map(
          (c) => c.text,
        ),
        wiki: wikiSet.has(id),
      };
    });

  const pack = renderContextPack(sources, options?.maxChars ?? contextPackBudgetChars());
  const bySource = new Map(sources.map((source) => [source.docId, source]));
  return {
    ...pack,
    mode,
    citations: pack.docIds.flatMap((id) => {
      const source = bySource.get(id);
      return source
        ? [{ docId: id, title: source.title, wiki: Boolean(source.wiki), chunks: source.chunks.length }]
        : [];
    }),
  };
}
