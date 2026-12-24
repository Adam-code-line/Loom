/**
 * 检索评测黄金集的解析（A1）——纯函数零 IO。
 *
 * 黄金集**不写死 docId**：库里文档会重建、迁移、删除，写死 id 的黄金集一周就废。
 * 这里用「标题锚」（标题子串）在运行时解析成 docId：
 *
 *   - 锚命中 1 篇 → 该篇就是期望；
 *   - 锚命中多篇（同名文档）→ 全部计入期望，判定更宽松（不冤枉检索）；
 *   - 锚命中 0 篇 → 记入 missingAnchors；整条用例的期望集合为空时，**该用例不参与评分**
 *     （宁可少评一条，也不能把"黄金集过期"算成"检索变差"）。
 *
 * 口径只此一份：`scripts/eval-retrieval.ts` 与 `verify/retrieval-eval.test.ts` 都消费它。
 */

/** 黄金集里的一条：口语化问题 + 期望命中的文档标题锚。 */
export interface GoldenCase {
  query: string;
  /** 标题子串（忽略大小写与空白）；不要直接抄标题全文——那等于考"原题复现"。 */
  expectTitles: string[];
  /** 为什么问这句（标注给后来改黄金集的人看）。 */
  note?: string;
}

/** 解析用的文档摘要（只取黄金集需要的字段，不绑 Prisma 行类型）。 */
export interface GoldenDoc {
  id: string;
  title: string;
}

/** 解析后的用例。 */
export interface ResolvedCase {
  query: string;
  /** 解析出的期望 docId（去重）。为空表示这条不能评分。 */
  expected: string[];
  resolvedAnchors: string[];
  missingAnchors: string[];
  /** 命中多篇的锚（同名文档），提示标注可以更具体。 */
  ambiguousAnchors: string[];
  note?: string;
}

export interface GoldenResolution {
  cases: ResolvedCase[];
  /** 可以参与评分的用例数（expected 非空）。 */
  scoreable: number;
  /** 因锚全部失效而无法评分的用例。 */
  unscoreable: string[];
  /** 全集中所有失效锚（去重）——通常是标题被改名了。 */
  missingAnchors: string[];
}

/** 标题归一：小写 + 去掉所有空白（含全角空格）。只做这一层，不做同义词替换。 */
export function normalizeAnchor(text: string): string {
  return text.toLowerCase().replace(/\s+/g, "");
}

/**
 * 把黄金集按当前库里的文档解析成 docId。
 *
 * 复杂度 O(cases × anchors × docs)：黄金集几十条、库几十到几千篇，脚本里跑无所谓；
 * 真要上万篇时这里该换成倒排，但那是规模问题出现之后再改（B4）。
 */
export function resolveGoldenCases(cases: GoldenCase[], docs: GoldenDoc[]): GoldenResolution {
  const normalizedDocs = docs.map((doc) => ({ id: doc.id, key: normalizeAnchor(doc.title) }));
  const missing = new Set<string>();

  const resolved: ResolvedCase[] = cases.map((item) => {
    const expected: string[] = [];
    const resolvedAnchors: string[] = [];
    const missingAnchors: string[] = [];
    const ambiguousAnchors: string[] = [];

    for (const anchor of item.expectTitles) {
      const key = normalizeAnchor(anchor);
      const hits = key ? normalizedDocs.filter((doc) => doc.key.includes(key)) : [];
      if (hits.length === 0) {
        missingAnchors.push(anchor);
        missing.add(anchor);
        continue;
      }
      resolvedAnchors.push(anchor);
      if (hits.length > 1) ambiguousAnchors.push(anchor);
      for (const hit of hits) expected.push(hit.id);
    }

    return {
      query: item.query,
      expected: [...new Set(expected)],
      resolvedAnchors,
      missingAnchors,
      ambiguousAnchors,
      note: item.note,
    };
  });

  const unscoreable = resolved.filter((item) => item.expected.length === 0).map((item) => item.query);
  return {
    cases: resolved,
    scoreable: resolved.length - unscoreable.length,
    unscoreable,
    missingAnchors: [...missing],
  };
}
