/**
 * 中文分词器（全项目唯一一份）。
 *
 * 原先它埋在 `lib/chat/block-examples.ts` 里，只服务"组件签名的词法预取"。
 * P2 的文档检索要用同一套切法，如果各写一份，会出现"提示词那边能匹配、搜索这边
 * 匹配不上"的怪事——分词行为必须只有一处定义。
 *
 * 三种字符分开处理：
 *   - 英文 / 数字：按连续段取，长度 1 的丢掉（`a`、`1` 这种噪声只会制造假命中）；
 *   - 中文：`Intl.Segmenter` 按词切，单字丢掉（"的""了"几乎每篇都有）；
 *   - 退化（没有 `Intl.Segmenter` 的运行时）：中文按 bigram 切，召回比整句好得多。
 */

import { stripInlineImages } from "@/lib/documents/images";

const SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh", { granularity: "word" })
    : null;

export function tokenize(text: string): string[] {
  const src = text.toLowerCase();
  const out: string[] = [];

  for (const match of src.matchAll(/[a-z0-9]+/g)) {
    if (match[0].length >= 2) out.push(match[0]);
  }

  /**
   * 中文走**双份**：词 + bigram。
   *
   * `Intl.Segmenter` 的词典并不全：实测"季度复盘"只会切出"季度"，
   * "复盘"被拆成单字，然后被"单字丢弃"规则扔掉 —— 结果就是**文档里明明有这个
   * 词，搜"复盘"却搜不到**。bigram 是召回保险：两个字的词一定能被 bigram 命中。
   *
   * 代价是索引变大（约 2–3 倍）。个人文档规模下这点空间换"搜得到"很划算；
   * 真到了需要压缩索引的体量，再按 `searchText` 长度做取舍。
   */
  const cjkRuns = src.replace(/[^\u4e00-\u9fa5]+/g, " ").split(/\s+/).filter(Boolean);

  if (SEGMENTER) {
    for (const part of SEGMENTER.segment(src)) {
      const word = part.segment.trim();
      if (word.length >= 2 && /[\u4e00-\u9fa5]/.test(word)) out.push(word);
    }
  }

  for (const run of cjkRuns) {
    for (let i = 0; i + 2 <= run.length; i += 1) out.push(run.slice(i, i + 2));
  }

  return out;
}

/** 去重但保序：写进 `searchText` 时不关心顺序，但调试时想看"先出现什么"。 */
export function uniqueTokens(text: string): string[] {
  return [...new Set(tokenize(text))];
}

/**
 * 生成 `Document.searchText`：**空格分隔的词串**。
 *
 * 为什么是"预先切好的词串"而不是把原文丢给 `to_tsvector`：
 * PostgreSQL 自带的分词不切中文（`simple` / `english` 都按空白切），
 * 装 `zhparser` 在 Windows 上是部署负担。所以切词在应用侧做，
 * 索引用 `simple` 配置——零扩展依赖，也不会出现第二套分词行为。
 *
 * 标题权重靠"重复三次"体现（`ts_rank` 会把词频算进去），比引入 `setweight` 简单得多，
 * 效果差别在这个体量下看不出来。
 */
export function buildSearchText(input: {
  title: string;
  content: string;
  tags?: string[];
  /** AI 生成的摘要（docs/03-文档系统与协作/上下文系统设计.md §3.2）：最浓缩的语义文本，进检索列。 */
  summary?: string;
}): string {
  /**
   * 这里**故意不去重**：`ts_rank` 看的是词频，标题词出现两次才会被加权。
   * 早期版本在最后 `new Set()` 了一次，权重就悄悄消失了——不是 bug 的 bug，
   * 所以写在注释里。
   */
  return [
    ...uniqueTokens(input.title),
    ...uniqueTokens(input.title), // 标题两次：压过正文里的同一个词
    // 文档里的用户附图是内联 base64（单图可达 2MB）：不剥掉的话分词会把
    // 几十万个无意义 base64 片段塞进检索列，既没语义又拖垮写入。
    ...uniqueTokens(stripInlineImages(input.content)),
    ...(input.summary ? uniqueTokens(input.summary) : []),
    ...(input.tags ?? []).flatMap((tag) => uniqueTokens(tag)),
  ].join(" ");
}
