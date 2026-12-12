/**
 * 文档标签的**唯一口径**（docs/03-文档系统与协作/文档标签自动采用与主题编译联动方案.md §3）。
 *
 * 目标模型：`Document.tags` 是**唯一有效标签**——人工打的与 AI 自动采用的都在这一列，
 * 列表 / 筛选 / 检索 / 主题 / 图谱 / 体检全部只读它。另外两列只是辅助：
 *
 *   - `aiTags`：最近一次 AI 建议的快照（不再直接当标签用，供"再补一批"与审计）；
 *   - `tagRejected`：用户明确删掉的 AI 标签（拒绝名单），下一轮生成不再加回来。
 *
 * 五条规则（全部有回归守着，见 `verify/doc-tags.test.ts`）：
 *   1. **写前归一**：trim + 去前导 `#` + 小写；归一后为空的丢弃；
 *      `#` 只是展示前缀，存的是标签本体（与 TagEditor 同口径）；
 *   2. **去重保序**：先出现的形态赢，顺序即展示顺序（不排序，用户的排列不被改写）；
 *   3. **只增不删**：AI 自动采用只往 tags 追加；删标签只能由人做（拒绝名单随人走）；
 *   4. **拒绝名单**：人删掉的 AI 标签进 `tagRejected`；人重新加回来就移出；
 *   5. **上限**：单份文档 `DOC_TAGS_MAX` 条，模型单次最多 `AI_TAGS_MAX` 条。
 *
 * 纯函数、不碰数据库：写入点（PATCH / 语义生成 / 提案签收）负责读→算→落库。
 */

import { docTagList, type DocTags } from "@/lib/documents/taxonomy";

/** 单份文档的有效标签上限（agent 提案、语义采用、人工编辑同一口径）。 */
export const DOC_TAGS_MAX = 24;

/** 模型单次输出的标签上限（与 `SemanticsSchema.tags` 的 max(8) 一致）。 */
export const AI_TAGS_MAX = 8;

/** 标签归一：trim + 去前导 `#` + 小写。空串表示"这不是一个标签"。 */
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim().toLowerCase();
}

/** 归一 + 丢空 + 去重（保序）。不截断——上限由调用点按场景决定。 */
export function normalizeTags(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = normalizeTag(item);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/** 解析标签列（DB 的 JSON 字符串 / 已解析数组 / null）并归一。 */
export function parseTags(raw: DocTags): string[] {
  return normalizeTags(docTagList(raw));
}

/** 两组标签在**归一后**是否等价（顺序、大小写、重复都不算差异）。 */
export function sameTagSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(normalizeTags(a));
  const right = new Set(normalizeTags(b));
  if (left.size !== right.size) return false;
  for (const tag of right) if (!left.has(tag)) return false;
  return true;
}

/**
 * 自动采用：把 AI 建议的标签并进有效标签（**只增不删**）。
 *
 * - 已在 `current` 里的不动（保留用户原有顺序与大小写形态）；
 * - 命中 `rejected` 的跳过（用户删过它，说明不想要）；
 * - 追加到末尾，总数不超过 `DOC_TAGS_MAX`，超出部分直接丢弃；
 * - `added` 是本次真正新增的标签，调用方据此决定"要不要重跑归属判定"。
 */
export function mergeAdoptedTags(
  current: readonly string[],
  suggested: readonly string[],
  rejected: readonly string[] = [],
): { tags: string[]; added: string[] } {
  const tags = normalizeTags(current).slice(0, DOC_TAGS_MAX);
  const existing = new Set(tags);
  const rejectedSet = new Set(normalizeTags(rejected));
  const added: string[] = [];
  for (const tag of normalizeTags(suggested)) {
    if (tags.length + added.length >= DOC_TAGS_MAX) break;
    if (existing.has(tag) || rejectedSet.has(tag)) continue;
    added.push(tag);
  }
  return { tags: [...tags, ...added], added };
}

/**
 * 人工编辑标签后的对齐：算有效标签 + 维护拒绝名单。
 *
 * - `next` 归一、去重、截到 `DOC_TAGS_MAX`（人可以在界面上自由增删）；
 * - 被删掉且**曾是 AI 建议**（在 `aiTags` 快照里）的标签进拒绝名单——
 *   否则下一轮语义生成会把它加回来，用户等于白删；
 * - 被删掉但从来不是 AI 建议的标签（纯人工标签）不进拒绝名单，删了就删了；
 * - 人重新加回一个拒绝名单里的标签 = 明确想要，从拒绝名单移除。
 */
export function reconcileManualTagEdit(input: {
  /** 编辑前的有效标签（库里现在的值）。 */
  current: readonly string[];
  /** 编辑后客户端提交的标签（整份替换）。 */
  next: readonly string[];
  /** 最近一次 AI 建议的快照：只有这些标签的删除才值得记进拒绝名单。 */
  aiTags: readonly string[];
  /** 已有的拒绝名单。 */
  rejected: readonly string[];
}): { tags: string[]; rejected: string[] } {
  const tags = normalizeTags(input.next).slice(0, DOC_TAGS_MAX);
  const kept = new Set(tags);
  const before = new Set(normalizeTags(input.current));
  const suggested = new Set(normalizeTags(input.aiTags));
  const rejected = new Set(normalizeTags(input.rejected));

  for (const tag of before) {
    if (kept.has(tag)) continue;
    if (suggested.has(tag)) rejected.add(tag);
  }
  for (const tag of kept) rejected.delete(tag);

  return { tags, rejected: [...rejected] };
}
