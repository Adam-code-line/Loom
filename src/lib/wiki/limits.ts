/**
 * Wiki 取数上限的**唯一来源**（领域口径单一来源修复方案 P4）。
 *
 * 这些数字只表达「一次最多取多少用于展示」，不表达「库里一共有多少」。
 * 调用方必须配合 `truncated` 使用；会改变业务答案的查询（主题归属、
 * wiki_upsert 查重、待并入分配）不得用固定 take 截断。
 */
export const WIKI_INDEX_LIMITS = {
  syntheses: 500,
  docs: 1000,
  indexes: 200,
  links: 2000,
  /** 首页「知识目录」每张索引卡最多列几个主题（其余走索引页）。 */
  navTopicsPerIndex: 6,
} as const;

/**
 * 「让 AI 整理索引结构」提案的动作上限（方案 §5.4 / P3）。
 *
 * 单条提案是一次可整批签收的结构调整：移动与新建都封顶，
 * 避免模型一次把整棵树推倒重来（人也没法逐条核对）。
 */
export const WIKI_STRUCTURE_PROPOSAL_LIMITS = {
  /** 一次提案最多移动 / 归位多少个节点。 */
  maxMoves: 20,
  /** 一次提案最多新建多少个索引。 */
  maxCreates: 8,
  /** 未归入主题达到这个数才建议新建索引（少于 3 篇不值得单开）。 */
  candidateMinTopics: 3,
} as const;

export interface WikiIndexTruncated {
  syntheses: boolean;
  docs: boolean;
  indexes: boolean;
  topicLinks: boolean;
}
