/**
 * 检索链的唯一公开入口（R1 收口）。
 *
 * 一次"检索 → 注入"原先跨 `documents/search.ts` / `context/vector-store.ts` /
 * `chat/context-pack.ts` / `chat/context-pack-render.ts` 四个文件，要改融合权重、
 * 加一次重排或调预算，得同时理解四处。收口后**外部只 import `@/lib/retrieval`**，
 * 模块内部按职责分层（只搬不改，行为与批 0 基线一致）：
 *
 *   query.ts        查询归一（A2 的查询改写接在这里）
 *   recall.ts       词法 + 向量多路召回 → RRF 融合（A2 的重排接在 fuse 之后）
 *   fuse.ts         RRF 纯函数
 *   limits.ts       取数上限唯一来源
 *   vector-store.ts 向量存储与检索（pgvector 主路 + 进程内降级）
 *   pack.ts         三级注入（index → 主题页整页 → chunk）
 *   pack-render.ts  组包渲染与预算裁剪（纯函数，零 IO）
 *
 * 依赖方向：`retrieval → documents`（可见性谓词 / 派生写通道），
 * 反向只允许"读模型调用检索"（如 `documents/list.ts`），不得在 retrieval 里 import 页面或 API。
 */

export { searchTokens } from "./query";
export { fuseRanks } from "./fuse";
export { CHUNKS_PER_DOC, FUSION_POOL, RERANK_CANDIDATES, RERANK_TOP, RRF_K, VECTOR_K } from "./limits";
export { searchAllDocumentIds, searchDocumentIds } from "./recall";
export type { DocSearchFilters, DocSearchOptions, DocSearchResult } from "./recall";
export { rerankDocumentIds, rerankEnabled } from "./rerank";
export type { RerankCandidate } from "./rerank";
export {
  ensurePgVector,
  persistChunkVectors,
  persistDocVector,
  relatedDocsByVector,
  searchChunkVectors,
} from "./vector-store";
export type { ChunkHit, RelatedDocHit } from "./vector-store";
export { buildContextPack } from "./pack";
export {
  CITATION_QUOTE_CHARS,
  clipFullPage,
  contextPackBudgetChars,
  DOC_LINE_BUDGET,
  PACK_HEADER,
  renderContextPack,
  wikiFullPageRatio,
} from "./pack-render";
export type {
  ContextPack,
  ContextPackCitation,
  ContextPackCitationChunk,
  PackChunk,
  PackSource,
} from "./pack-render";
