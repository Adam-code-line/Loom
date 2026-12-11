/**
 * L1 意图判定（docs/03-文档系统与协作/上下文系统设计.md §5.1）：这轮对话要不要查用户文档？
 *
 * 为什么要有这道闸门：检索 + 注入不是免费的——一次 embedding 调用 + 一段
 * 上下文 token。而"帮我写个正则"这类请求查文档只会带回噪声。三道闸门里
 * L0（检索空）与 L2（预算裁剪）在后面，L1 是最便宜、也最常拦住浪费的一道。
 *
 * 形态对齐 `block-examples.ts` 的 INTENT_RULES / PAGE_INTENT 模式：
 * 正则表达"人工确认过的强关联"，精确但脆；刻意不追求覆盖所有说法——
 * 判定错了的代价只是"多查一次"或"这轮没带上下文"，都不是不可恢复的错误。
 *
 * 纯函数、零 IO，verify 直接可测。
 */

/** 正向规则：命中任意一条 → 值得查文档。 */
const DOCUMENT_INTENT_RULES: Array<{ test: RegExp; label: string }> = [
  { test: /计划|安排|待办|日程|优先级/, label: "plan" },
  { test: /今天|昨天|上午|下午|这周|本周|上周|最近|近期/, label: "time" },
  { test: /上次|之前|那天|前面提到|历史/, label: "recall" },
  { test: /总结|摘要|纪要|回顾|复盘|汇总|整理/, label: "summarize" },
  { test: /笔记|文档|资料|记录|备忘|存档/, label: "docs" },
  { test: /我的|我们(的|这边)?(项目|方案|需求|进度|结论|讨论)/, label: "mine" },
  { test: /方案|需求|分析|结论|进展|调研/, label: "work" },
];

/**
 * 负向规则：命中任意一条 → 不查（哪怕同时命中正向——"写个总结的代码"
 * 这类混合句，保守起见放代码路优先：代码上下文查文档几乎必带噪声）。
 */
const NEGATIVE_RULES: Array<{ test: RegExp; label: string }> = [
  { test: /代码|函数|正则|脚本|实现一个|写一个.*(组件|接口|类)|debug|调试|报错|堆栈/, label: "code" },
  { test: /翻译|translate/i, label: "translate" },
  { test: /^(你好|嗨|哈喽|hi|hello|在吗|谢谢|感谢|辛苦)/i, label: "chitchat" },
];

export interface IntentDecision {
  search: boolean;
  /** 判定依据，进 context.inject 事件（不记用户输入本身——可观测性规矩）。 */
  reason: string;
}

/**
 * L1：判"这轮要不要查文档"。
 *
 * 判定顺序：负向优先（明确不做的事先排除），再正向，都没命中默认不查——
 * 默认保守：宁可少注入（丢的是上下文质量），不可滥注入（污染每轮回答）。
 */
export function decideContextIntent(userText: string): IntentDecision {
  const text = (userText ?? "").trim();
  if (!text) return { search: false, reason: "empty" };

  for (const rule of NEGATIVE_RULES) {
    if (rule.test.test(text)) return { search: false, reason: `negative:${rule.label}` };
  }
  for (const rule of DOCUMENT_INTENT_RULES) {
    if (rule.test.test(text)) return { search: true, reason: `positive:${rule.label}` };
  }
  return { search: false, reason: "none" };
}
