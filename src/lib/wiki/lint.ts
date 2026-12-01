import { contentHash } from "./content-hash";

/**
 * 文档体检的纯逻辑（智库实施方案 P2，LINT 先事件留痕的拍板）。
 *
 * 回答三个问题——这份知识库里的文档"是否还活着、还连得上"：
 *   1. **孤儿**：无标签 / 未分类 / 无溯源 / 无共享，四条占二即孤立
 *      （单条太常见不构成问题；Foam Orphans 的判据思路）；
 *   2. **语义缺失**：生成失败，或内容已改导致 AI 建议过期（与语义生成同一个
 *      哈希判据 lib/wiki/content-hash）；
 *   3. **引用失效**：主题页 sourceDocIds 里记录的源文档已不存在
 *      （wiki_upsert 落点写入，引用刻意不是外键——删除保留，由体检指出）。
 *
 * 只诊断、不开药：本模块不写任何数据（幂等脚本 verify/wiki-lint.ts 是唯一
 * 调用方，跑完打 wiki.lint 事件 + 控制台报告）。体检视图（文档区入口）随 P3。
 *
 * 全部纯函数：verify/wiki-lint.test.ts 直测，不连库。
 */

/** 体检输入：脚本从 Document 行 + DocumentShare 算好传入（shared 是算好的布尔）。 */
export interface LintDocInput {
  id: string;
  title: string;
  ownerId: string;
  /** 草稿不查语义（本来就不排程，报了全是噪音），其余照查。 */
  inbox: boolean;
  docKind: string;
  /** 人工标签——AI 建议标签（aiTags）不算：建议不是承诺，不构成"有人认领"。 */
  tags: string[];
  sourceConversationId?: string | null;
  sourceMessageIds: string[];
  /** 已共享：发布（shareId）或存在 DocumentShare 授权行，任一即真。 */
  shared: boolean;
  semanticsStatus: string;
  semanticsHash: string;
  content: string;
  /** wiki_upsert 记录的源文档引用（人工文档为空数组）。 */
  sourceDocIds: string[];
}

export type LintIssueKind = "orphan" | "semantic" | "dangling_source";

export interface LintIssue {
  kind: LintIssueKind;
  docId: string;
  title: string;
  ownerId: string;
  /** 人话原因列表（直接进报告与事件）。 */
  reasons: string[];
  /** 仅 kind="dangling_source"：已不存在的源文档 id。 */
  missingDocIds?: string[];
}

export interface LintReport {
  checked: number;
  issues: LintIssue[];
}

/** 孤儿判定阈值：四条占二（方案 §五），一条不报。 */
export const ORPHAN_MIN_REASONS = 2;

/**
 * 孤儿判据的逐条核对（导出是为了测试与报告能分别说清"占了哪几条"）。
 * 无标签 / 未分类 / 无溯源 / 无共享，全中的文档也不一定是问题——所以占二才报。
 */
export function orphanReasons(input: LintDocInput): string[] {
  const reasons: string[] = [];
  if (input.tags.length === 0) reasons.push("无标签");
  if (!input.docKind) reasons.push("未分类");
  if (!input.sourceConversationId && input.sourceMessageIds.length === 0) reasons.push("无溯源");
  if (!input.shared) reasons.push("无共享");
  return reasons;
}

/**
 * 语义缺失判据（与语义生成同一哈希判据）：
 *   - failed：生成失败过，用户一直没看到 AI 建议；
 *   - 哈希不一致：内容已改，AI 建议是基于旧版本的（检索用旧值照常工作，但该重生成了）；
 *   - 从未生成（非草稿却无哈希）：P0 之前的老文档常态，如实报"尚未生成"。
 * 草稿（inbox）跳过：§3.2 约定草稿不排语义生成。
 */
export function semanticReasons(input: LintDocInput): string[] {
  if (input.inbox) return [];
  const reasons: string[] = [];
  if (input.semanticsStatus === "failed") reasons.push("语义生成失败");
  if (!input.semanticsHash) {
    reasons.push("语义字段尚未生成");
  } else if (input.semanticsHash !== contentHash(input.content)) {
    reasons.push("AI 语义过期（内容已改，建议重新生成）");
  }
  return reasons;
}

/** 引用失效：sourceDocIds 里已不存在的源文档 id（顺序保持落库顺序）。 */
export function danglingSourceIds(input: LintDocInput, existingIds: ReadonlySet<string>): string[] {
  return input.sourceDocIds.filter((id) => !existingIds.has(id));
}

/** 全量体检：三张清单一次算完，不碰库。 */
export function lintWiki(inputs: LintDocInput[], existingIds: ReadonlySet<string>): LintReport {
  const issues: LintIssue[] = [];
  for (const input of inputs) {
    const orphan = orphanReasons(input);
    if (orphan.length >= ORPHAN_MIN_REASONS) {
      issues.push({
        kind: "orphan",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        reasons: orphan,
      });
    }
    const semantic = semanticReasons(input);
    if (semantic.length > 0) {
      issues.push({
        kind: "semantic",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        reasons: semantic,
      });
    }
    const missing = danglingSourceIds(input, existingIds);
    if (missing.length > 0) {
      issues.push({
        kind: "dangling_source",
        docId: input.id,
        title: input.title,
        ownerId: input.ownerId,
        reasons: missing.map((id) => `引用的源文档不存在：${id}`),
        missingDocIds: missing,
      });
    }
  }
  return { checked: inputs.length, issues };
}
