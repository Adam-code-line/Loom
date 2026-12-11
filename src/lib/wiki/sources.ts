import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";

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
 * 派生内容的 docKind：索引页 / 主题页 / 每日简报本身都是生成物，
 * 不能作为主题页来源，也不该进编译素材（曾把《知识库索引》《今日上下文》写成来源）。
 * 回填、签收、新建提案与 wiki_compile 素材共用这一份口径。
 */
export const DERIVED_DOC_KINDS = ["index", "synthesis", "brief"] as const;

/** 历史简报的 docKind 是 note/session，回填与素材只能按约定标签识别。 */
export const BRIEF_TAG = "简报";

/**
 * 「正式文档」的统一 where：**非草稿 + 非派生内容**（索引页 / 主题页 / 简报）。
 *
 * 覆盖统计、待并入、未归档、编译素材、来源声明、阅读导航必须共用这一份口径。
 *
 * 为什么把 `inbox` 也收进来：只排派生内容会让人以为"正式"已经涵盖草稿，
 * 于是各处自己补 `inbox: false`——同一条业务定义散成多份，迟早漂移。
 * 事实上已经漂移过一次：主题页排了简报、首页没排，《今日上下文》被算成
 * 「前端」的待并入文档，而且永远并不掉。
 */
export function formalDocWhere(): Prisma.DocumentWhereInput {
  return {
    inbox: false,
    docKind: { notIn: [...DERIVED_DOC_KINDS] },
    NOT: { tags: { contains: `"${BRIEF_TAG}"` } },
  };
}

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
