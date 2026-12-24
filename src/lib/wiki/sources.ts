import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { syncDocumentSources } from "@/lib/documents/sources";
import { formalDocWhere, TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { logEvent } from "@/lib/observability";
import { recordWikiUpdate } from "@/lib/wiki/updates-record";

/**
 * 主题页来源声明（`Document.sourceDocIds`）的归一（主题页编译一致性方案 P0-1）。
 *
 * 「归属」在三层各有说法：正文写了什么（内容层）、声明了哪些来源（`sourceDocIds`）、
 * 标签是否相关（弱相关）。本模块只负责**声明层**的三件确定的事：
 *
 *   1. 从正文里认出 `[doc_x]` 形式的引用——服务端兜底，模型漏传 `sourceDocIds`
 *      时仍能补全；
 *   2. 把候选来源并进现有声明：**只增不减**，去重、去自引；
 *   3. 进库前校准：真实存在、对 viewer 可见、且不是派生内容（索引 / 主题页 / 简报）。
 *
 * 覆盖统计、待并入、状态判定都属于派生层（`topics.ts`），这里不做。
 */

/**
 * 正文里的文档引用：`doc_` + 6–16 位 base36。
 * 生成口径是 8 位（`createDoc` 的 `Math.random().toString(36).slice(2, 10)`），
 * 放宽下限兼容历史 / 手动补的 id；上限防止把超长串误吞。
 * 两侧加边界断言：不把 `idoc_xxx` / 17 位 id 的前 16 位当成引用（截断 id 只会污染候选）。
 * 代码围栏里的示例 id 也会被提取——由调用方的可见性校验兜底（不存在的直接丢弃）。
 */
const DOC_ID_REF = /(?<![a-z0-9_])doc_[a-z0-9]{6,16}(?![a-z0-9])/g;

/**
 * 文档分类（正式 / 派生 / 简报）统一由 `@/lib/documents/taxonomy` 定义。
 * 本模块只负责**来源声明**这一层：引用解析、并集、进库前校准。
 */

/** 按出现顺序去重，提取正文里的 docId 引用。 */
export function extractDocIdRefs(content: string): string[] {
  return [...new Set(content.match(DOC_ID_REF) ?? [])];
}

export interface UnionSourceOptions {
  /** 自引排除：主题页把自己声明成来源没有意义。 */
  excludeId?: string;
}

/**
 * 来源声明并集（只增不减）：existing 原样保留，incoming 去重后追加。
 * 不做存在性校验——那是 `filterVisibleSourceIds` 的职责（纯函数保持可直测）。
 */
export function unionSourceDocIds(
  existing: readonly string[],
  incoming: readonly string[],
  options: UnionSourceOptions = {},
): string[] {
  const out = new Set<string>();
  for (const id of existing) {
    const value = id.trim();
    if (value) out.add(value);
  }
  for (const id of incoming) {
    const value = id.trim();
    if (!value || value === options.excludeId) continue;
    out.add(value);
  }
  return [...out];
}

/**
 * 自动并入的集合运算（纯函数，verify 直测）：本次**新增**的 id 同时进
 * `sourceDocIds` 与 `autoSourceDocIds`（主流程审查 M11）。
 *
 * auto 名册只收本次新增的 id——人工编译 / 提案签收写入的来源永不进自动名册，
 * 因此撤销只可能动自动补入的那部分。
 */
export function mergeAutoSourceIds(
  sourceDocIds: readonly string[],
  autoSourceDocIds: readonly string[],
  incoming: readonly string[],
  excludeId?: string,
): { sourceDocIds: string[]; autoSourceDocIds: string[]; addedIds: string[] } {
  const before = new Set(sourceDocIds.map((id) => id.trim()).filter(Boolean));
  const source = unionSourceDocIds(sourceDocIds, incoming, { excludeId });
  const addedIds = source.filter((id) => !before.has(id));
  return {
    sourceDocIds: source,
    autoSourceDocIds: unionSourceDocIds(autoSourceDocIds, addedIds),
    addedIds,
  };
}

/**
 * 撤销一条自动并入（纯函数）：只允许移除自动名册里的 id，两列同步删除。
 * 不在自动名册的 id（人工 / 签收写入）原样保留，`removed=false`。
 *
 * 注：撤销只是移除声明，不会阻止再次自动并入——标签仍唯一匹配时，
 * 下一次自动整理（写事件 / 每日兜底）会重新补回；真正不想归入请调整标签。
 */
export function removeAutoSourceIds(
  sourceDocIds: readonly string[],
  autoSourceDocIds: readonly string[],
  docId: string,
): { sourceDocIds: string[]; autoSourceDocIds: string[]; removed: boolean } {
  const auto = unionSourceDocIds(autoSourceDocIds, []);
  const normalized = [...new Set(sourceDocIds.map((id) => id.trim()).filter(Boolean))];
  if (!auto.includes(docId)) {
    return { sourceDocIds: normalized, autoSourceDocIds: auto, removed: false };
  }
  return {
    sourceDocIds: normalized.filter((id) => id !== docId),
    autoSourceDocIds: auto.filter((id) => id !== docId),
    removed: true,
  };
}

export interface AutoAppendResult {
  /** 本次真正新增的来源数（聚合计数用）。 */
  added: number;
  /** 本次新增的 id（逐篇留痕用，M11 可追溯）。 */
  addedIds: string[];
}

const EMPTY_APPEND: AutoAppendResult = { added: 0, addedIds: [] };

/**
 * 把 docIds 自动并入某个主题页的来源声明（只增不减）。
 *
 * 只写来源元数据：不碰正文、不产提案、不调模型。用于「标签唯一命中」的
 * 低风险自动并入；多候选仍走 wiki_compile 提案。
 *
 * 两列一次写（主流程审查 M11）：新增 id 同时进 `sourceDocIds` 与
 * `autoSourceDocIds`，主题页据此标「自动并入」并可撤销。compare-and-set
 * 同时匹配两列旧值，避免与人工编辑 / 并发并入侵吞；命中 0 行重读重试一次。
 */
export async function appendSourceDocIds(
  ownerId: string,
  topicId: string,
  docIds: readonly string[],
): Promise<AutoAppendResult> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const row = await prisma.document.findFirst({
      where: { ownerId, id: topicId, docKind: TOPIC_DOC_KIND, inbox: false },
      select: { sourceDocIds: true, autoSourceDocIds: true },
    });
    if (!row) return EMPTY_APPEND;
    const merged = mergeAutoSourceIds(
      parseStringArray(row.sourceDocIds),
      parseStringArray(row.autoSourceDocIds),
      docIds,
      topicId,
    );
    if (merged.addedIds.length === 0) return EMPTY_APPEND;
    const applied = await prisma.$transaction(async (tx) => {
      const updated = await tx.document.updateMany({
        where: {
          id: topicId,
          ownerId,
          sourceDocIds: row.sourceDocIds,
          autoSourceDocIds: row.autoSourceDocIds,
        },
        data: {
          sourceDocIds: JSON.stringify(merged.sourceDocIds),
          autoSourceDocIds: JSON.stringify(merged.autoSourceDocIds),
        },
      });
      if (updated.count === 0) return false;
      // 关系层双写（R2）：与两列 JSON 同事务对齐。
      await syncDocumentSources(tx, topicId, merged.sourceDocIds, merged.autoSourceDocIds, "auto");
      return true;
    });
    if (applied) {
      await recordWikiUpdate({
        ownerId,
        level: "topic",
        kind: "topic_sources_changed",
        documentId: topicId,
        detail: { addedSourceIds: merged.addedIds, via: "auto_merge" },
      });
      return { added: merged.addedIds.length, addedIds: merged.addedIds };
    }
  }
  return EMPTY_APPEND;
}

/**
 * 撤销一条「自动并入」来源（主流程审查 M11）：两列同步移除。
 *
 * 只认自动名册里的 id——人工 / 签收写入的来源不可从这里撤销。同样的
 * compare-and-set 防并发；成功记一条 `wiki.merge.auto_undo` 审计事件。
 */
export async function removeAutoSourceDocId(
  ownerId: string,
  topicId: string,
  docId: string,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const row = await prisma.document.findFirst({
      where: { ownerId, id: topicId, docKind: TOPIC_DOC_KIND, inbox: false },
      select: { sourceDocIds: true, autoSourceDocIds: true },
    });
    if (!row) return false;
    const next = removeAutoSourceIds(
      parseStringArray(row.sourceDocIds),
      parseStringArray(row.autoSourceDocIds),
      docId,
    );
    if (!next.removed) return false;
    const applied = await prisma.$transaction(async (tx) => {
      const updated = await tx.document.updateMany({
        where: {
          id: topicId,
          ownerId,
          sourceDocIds: row.sourceDocIds,
          autoSourceDocIds: row.autoSourceDocIds,
        },
        data: {
          sourceDocIds: JSON.stringify(next.sourceDocIds),
          autoSourceDocIds: JSON.stringify(next.autoSourceDocIds),
        },
      });
      if (updated.count === 0) return false;
      // 关系层双写（R2）：撤销同样要在同一事务里删行，避免读路径看到旧关系。
      await syncDocumentSources(tx, topicId, next.sourceDocIds, next.autoSourceDocIds, "auto");
      return true;
    });
    if (applied) {
      logEvent("wiki.merge.auto_undo", { topicId, docId });
      await recordWikiUpdate({
        ownerId,
        level: "topic",
        kind: "topic_sources_changed",
        documentId: topicId,
        detail: { removedSourceIds: [docId], via: "auto_undo" },
      });
      return true;
    }
  }
  return false;
}

/**
 * 过滤出**真实存在、对 viewer 可见、且能当来源**的 docId，保持入参顺序。
 *
 * 为什么在服务端再查一次：正文引用与模型声明都可能编造 / 指到已删除、已撤权
 * 或派生内容（索引页 / 主题页 / 简报），声明层进库前必须校准，否则
 * 「来源数 / 知识树」会长期被幽灵 id 与派生页污染。
 * 用 view 角色就够——来源只是溯源引用，不代表对方可编辑。
 */
export async function filterVisibleSourceIds(
  viewerId: string,
  ids: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (unique.length === 0) return [];
  const visibility = await loadVisibility(viewerId);
  const rows = await prisma.document.findMany({
    where: {
      AND: [
        { id: { in: unique } },
        docVisibleWhere(visibility, "view"),
        formalDocWhere(),
      ],
    },
    select: { id: true },
  });
  const visible = new Set(rows.map((row) => row.id));
  return unique.filter((id) => visible.has(id));
}

/**
 * 主题声明引用、但不在当前用户自有文档集内的来源（共享文档）。
 *
 * 只用于来源解析与主题状态判定：不进入主题成员、待并入与 Wiki 文档列表。
 * 可见性按 view 收口——共享给我看，就允许它作为我的主题来源。
 */
export interface ExternalSourceDoc {
  id: string;
  title: string;
  summary: string;
  docKind: string;
  inbox: boolean;
  folderId: string | null;
  pinned: boolean;
  tags: string;
  sourceDocIds: string;
  updatedAt: Date;
}

const EXTERNAL_SOURCE_SELECT = {
  id: true,
  title: true,
  summary: true,
  docKind: true,
  inbox: true,
  folderId: true,
  pinned: true,
  tags: true,
  sourceDocIds: true,
  updatedAt: true,
} as const;

/**
 * 取「被主题声明、但不在 knownIds 里」的可见正式文档。
 *
 * 只查缺失的 id；没有缺失时不产生额外查询。写入端 `filterVisibleSourceIds`
 * 与这里使用同一份可见性 + 正式文档谓词，避免「写入通过、读取判 broken」。
 */
export async function loadExternalSourceDocs(
  viewerId: string,
  declaredIds: readonly string[],
  knownIds: ReadonlySet<string>,
): Promise<ExternalSourceDoc[]> {
  const missing = [...new Set(declaredIds)].filter((id) => id && !knownIds.has(id));
  if (missing.length === 0) return [];
  const visibility = await loadVisibility(viewerId);
  return prisma.document.findMany({
    where: {
      AND: [
        { id: { in: missing } },
        docVisibleWhere(visibility, "view"),
        formalDocWhere(),
      ],
    },
    select: EXTERNAL_SOURCE_SELECT,
  });
}
