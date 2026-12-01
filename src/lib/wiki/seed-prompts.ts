/**
 * 智库可感知方案 阶段一的纯逻辑：预设指令模板 + 库状态文案。
 *
 * 模板卡的使命是把"产生"的门槛从"会和 AI 深聊"降到"点一下"：
 * 点击 = 把 prompt 发进对话（EmptyState 的 onPick 通路 / /c/new?q= 链接），
 * AI 走 wiki_upsert 通路起草主题页 → Inbox 草稿 → 人审转正。
 * 措辞刻意不出现 docKind / Inbox 这类内部词，统一说"主题页 / 收件箱"。
 */

export interface SeedPrompt {
  /** 卡片标题（4-8 字，一眼看懂动作）。 */
  title: string;
  /** 卡片描述（说清会发生什么，不吹）。 */
  description: string;
  /** 点击后实际发送给 AI 的完整指令。 */
  prompt: string;
}

/**
 * 模板清单。prompt 里显式点名 wiki_upsert 与产物去向——提示词节教了模型
 * 这个工具，指令里再点一次名是双保险（不同模型对"整理成主题页"的理解
 * 泛化程度不一，点名最稳）。
 */
export const WIKI_SEED_PROMPTS: SeedPrompt[] = [
  {
    title: "建一篇入门主题页",
    description: "挑一个主题，AI 直接起草一篇结论先行的知识页",
    prompt:
      "帮我起草一篇《高效会议》主题页：用 wiki_upsert 归档。内容基于你的知识整理，" +
      "结论先行、说人话，可以用表格块对比做法，不确定的标「待确认」。",
  },
  {
    title: "建一篇决策记录",
    description: "把某个技术选型的权衡整理成可复查的页面",
    prompt:
      "帮我建一篇《本地优先 vs 云同步》主题页：用 wiki_upsert 归档。整理主流方案" +
      "的权衡与适用场景，给一个对比表格和结论，不确定的标「待确认」。",
  },
];

/** 库状态（/api/wiki/stats 的返回体形状，客户端组件与服务端共用）。 */
export interface WikiStats {
  /** 主题页（docKind=synthesis）数量。 */
  synthesisCount: number;
  /** 索引页（docKind=index）数量。 */
  indexCount: number;
  /** 全部文档数（含草稿）。 */
  docCount: number;
  /** 最近一次编译知识整理的时间（ISO；库空为 null）。 */
  lastIngestAt: string | null;
}

/**
 * 状态行文案。库完全为空时返回 null——空库显示"0 篇"是尴尬而不是存在感，
 * 这个状态该让位给模板卡（调用方据此切换两态）。
 */
export function formatWikiStatus(stats: WikiStats): string | null {
  if (stats.docCount === 0) return null;
  const wikiCount = stats.synthesisCount + stats.indexCount;
  const parts: string[] = [];
  if (wikiCount > 0) {
    parts.push(`${wikiCount} 篇主题页`);
  }
  const plain = stats.docCount - wikiCount;
  if (plain > 0) {
    parts.push(`${plain} 篇文档`);
  }
  let text = `你的智库：${parts.join(" · ") || "刚起步"}`;
  if (stats.lastIngestAt) {
    text += ` · 最近整理：${relativeDay(stats.lastIngestAt)}`;
  }
  return text;
}

/** 相对天数的极简版：今天 / 昨天 / N 天前（只用于状态行，精确时间没必要）。 */
function relativeDay(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "刚刚";
  const days = Math.floor((Date.now() - then) / 86_400_000);
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  return `${days} 天前`;
}
