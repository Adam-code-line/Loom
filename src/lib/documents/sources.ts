import { prisma } from "@/lib/db";

/**
 * 文档来源关系（批 4 R2）：`Document.sourceDocIds` ↔ `DocumentSource` 表的唯一口径。
 *
 * 三层职责：
 *  1. **写**：`syncDocumentSources` 在文档落库的同一事务里把关系行对齐到最新声明
 *     （新建 / 删除 / 翻转 auto），所有写路径只调它，不各自拼 SQL；
 *  2. **读**：`loadSourceDocIdsMap` 批量取关系行，`resolveSourceDocIds` 决定
 *     「关系表说了什么、JSON 只提供顺序」；
 *  3. **纯函数**：计划计算与合并规则可直测（`verify/doc-sources.test.ts`）。
 *
 * 为什么读路径不是简单「有行就用行」：`sourceDocIds` 的**顺序**是人工 / 编译写入的
 * 顺序（UI 按它展示来源），关系表只表达集合。所以成员以关系表为准、顺序沿用 JSON，
 * 表里有而 JSON 里没有的（部分写失败）追加在末尾；JSON 有而表里没有的视为已撤销，
 * 不复活。没有任何关系行的文档（如外部直接改库）整体回落到 JSON。
 */

/** 一次写意图：来源集合 + 其中哪些属于「自动并入」。 */
export interface SourceWritePlan {
  /** 需要新建的关系行。 */
  create: string[];
  /** 已存在、需要把 auto 从 false 翻成 true。 */
  autoOn: string[];
  /** 已存在、需要把 auto 从 true 翻成 false（当前不会发生，保留完整性）。 */
  autoOff: string[];
  /** 需要删除的关系行。 */
  remove: string[];
}

/** 关系行最小形状（供纯函数与测试使用）。 */
export interface SourceRowLike {
  sourceDocId: string;
  auto: boolean;
}

function dedupe(ids: readonly string[]): string[] {
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
}

/** 计算一次同步需要做的增量（纯函数，幂等：同一状态再算一次为空计划）。 */
export function planSourceSync(
  existing: readonly SourceRowLike[],
  sourceIds: readonly string[],
  autoIds: readonly string[] = [],
): SourceWritePlan {
  const wanted = dedupe(sourceIds);
  const wantedSet = new Set(wanted);
  const autoSet = new Set(dedupe(autoIds).filter((id) => wantedSet.has(id)));
  const existingMap = new Map(existing.map((row) => [row.sourceDocId, row.auto]));
  const plan: SourceWritePlan = { create: [], autoOn: [], autoOff: [], remove: [] };
  for (const id of wanted) {
    const current = existingMap.get(id);
    if (current === undefined) plan.create.push(id);
    else if (autoSet.has(id) && !current) plan.autoOn.push(id);
    else if (!autoSet.has(id) && current) plan.autoOff.push(id);
  }
  for (const row of existing) {
    if (!wantedSet.has(row.sourceDocId)) plan.remove.push(row.sourceDocId);
  }
  return plan;
}

export function isEmptyPlan(plan: SourceWritePlan): boolean {
  return (
    plan.create.length === 0 &&
    plan.autoOn.length === 0 &&
    plan.autoOff.length === 0 &&
    plan.remove.length === 0
  );
}

/**
 * 读侧的成员/顺序合并（纯函数）。
 *
 * `tableIds === undefined` 表示"该文档没有任何关系行"→ 整体回落到 JSON；
 * 有行时成员以关系表为准，顺序沿用 JSON（表里多出的追加在末尾）。
 */
export function resolveSourceDocIds(
  jsonIds: readonly string[],
  tableIds: readonly string[] | undefined,
): string[] {
  const json = dedupe(jsonIds);
  if (tableIds === undefined) return json;
  const table = dedupe(tableIds);
  const tableSet = new Set(table);
  const ordered = json.filter((id) => tableSet.has(id));
  const orderedSet = new Set(ordered);
  return [...ordered, ...table.filter((id) => !orderedSet.has(id))];
}

/**
 * 关系表的最小可用接口：`prisma.documentSource` 与事务客户端都满足它。
 * 用结构化类型而不是 `Prisma.TransactionClient`，既能在事务里复用，
 * 也能被守卫测试喂内存替身。
 */
export interface SourceDb {
  documentSource: {
    findMany(args: {
      where: { docId: string };
      select: { sourceDocId: true; auto: true };
    }): Promise<SourceRowLike[]>;
    createMany(args: {
      data: Array<{ docId: string; sourceDocId: string; auto: boolean; addedBy: string }>;
      skipDuplicates?: boolean;
    }): Promise<{ count: number }>;
    deleteMany(args: {
      where: { docId: string; sourceDocId: { in: string[] } };
    }): Promise<{ count: number }>;
    updateMany(args: {
      where: { docId: string; sourceDocId: { in: string[] } };
      data: { auto: boolean };
    }): Promise<{ count: number }>;
  };
}

/** 写入方式（只记渠道）。 */
export type SourceWriteMode = "compile" | "proposal" | "auto" | "backfill";

/**
 * 把关系行对齐到 `sourceIds`（`autoIds` 标记自动并入子集）。
 *
 * 必须在文档更新的**同一事务**里调用：关系表与 `sourceDocIds` 列要么一起变，
 * 要么一起不变。幂等——没有差异时不产生任何写。
 */
export async function syncDocumentSources(
  db: SourceDb,
  docId: string,
  sourceIds: readonly string[],
  autoIds: readonly string[] = [],
  addedBy: SourceWriteMode = "compile",
): Promise<SourceWritePlan> {
  const existing = (await db.documentSource.findMany({
    where: { docId },
    select: { sourceDocId: true, auto: true },
  })) as SourceRowLike[];
  const plan = planSourceSync(existing, sourceIds, autoIds);
  if (isEmptyPlan(plan)) return plan;
  if (plan.remove.length > 0) {
    await db.documentSource.deleteMany({ where: { docId, sourceDocId: { in: plan.remove } } });
  }
  if (plan.create.length > 0) {
    await db.documentSource.createMany({
      data: plan.create.map((sourceDocId) => ({
        docId,
        sourceDocId,
        auto: dedupe(autoIds).includes(sourceDocId),
        addedBy,
      })),
      skipDuplicates: true,
    });
  }
  if (plan.autoOn.length > 0) {
    await db.documentSource.updateMany({
      where: { docId, sourceDocId: { in: plan.autoOn } },
      data: { auto: true },
    });
  }
  if (plan.autoOff.length > 0) {
    await db.documentSource.updateMany({
      where: { docId, sourceDocId: { in: plan.autoOff } },
      data: { auto: false },
    });
  }
  return plan;
}

/**
 * 批量取关系行（读路径入口）：只返回**确实有关系行**的文档。
 * 缺失的 id 不在 Map 里，调用方据此回落到 JSON（`resolveSourceDocIds`）。
 */
export async function loadSourceDocIdsMap(
  docIds: readonly string[],
): Promise<Map<string, string[]>> {
  const ids = dedupe(docIds);
  const map = new Map<string, string[]>();
  if (ids.length === 0) return map;
  const rows = await prisma.documentSource.findMany({
    where: { docId: { in: ids } },
    select: { docId: true, sourceDocId: true },
    orderBy: [{ addedAt: "asc" }, { id: "asc" }],
  });
  for (const row of rows) {
    const list = map.get(row.docId) ?? [];
    list.push(row.sourceDocId);
    map.set(row.docId, list);
  }
  return map;
}

/**
 * 把一批含 `sourceDocIds`（JSON 字符串）的行换成关系表口径。
 * 返回新数组，不改入参；下游（主题索引 / 体检）继续吃 JSON 字符串即可。
 */
export function applyResolvedSources<T extends { id: string; sourceDocIds: string }>(
  rows: readonly T[],
  map: ReadonlyMap<string, string[]>,
  parseJson: (raw: string) => string[],
): T[] {
  return rows.map((row) => {
    const tableIds = map.get(row.id);
    if (tableIds === undefined) return row;
    const resolved = resolveSourceDocIds(parseJson(row.sourceDocIds ?? "[]"), tableIds);
    return { ...row, sourceDocIds: JSON.stringify(resolved) };
  });
}
