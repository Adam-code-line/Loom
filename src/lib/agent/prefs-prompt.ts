import {
  isDefaultWritingPrefs,
  type AgentWritingPrefs,
} from "@/lib/preferences/agent-writing";

import type { TaskKind } from "./types";

/**
 * 把产出偏好翻译成提示词里的一段（批 4-B）。
 *
 * 只输出**与当前 kind 相关**的条目：简报长度只对简报有意义、标签语言只对
 * 会产标签的任务有意义。全默认时返回 null——提示词与缓存不多一行字。
 *
 * 纯函数（verify 直测）：runner 只负责读偏好并传进来。
 */

/** 哪些 kind 会产标签（标签语言偏好相关）。 */
const TAG_KINDS: readonly TaskKind[] = ["inbox_triage", "lint_audit", "wiki_compile"];
/** 哪些 kind 会写总评/报告（语气偏好相关）。 */
const TONE_KINDS: readonly TaskKind[] = ["daily_brief", "lint_audit", "wiki_compile"];
/** 哪些 kind 会建议移动文件夹（suggestMoves 相关）。 */
const MOVE_KINDS: readonly TaskKind[] = ["inbox_triage", "lint_audit"];

export function describeWritingPrefs(
  kind: TaskKind,
  prefs: AgentWritingPrefs,
): string | null {
  if (isDefaultWritingPrefs(prefs)) return null;

  const lines: string[] = [];

  if (kind === "daily_brief" && prefs.briefLength !== "standard") {
    lines.push(
      prefs.briefLength === "short"
        ? "简报长度：简短——最多 3 条要点，一件事一行，不展开背景。"
        : "简报长度：详细——每条要点补一句背景与一条可执行的下一步建议。",
    );
  }

  if (TONE_KINDS.includes(kind) && prefs.tone !== "concise") {
    lines.push(
      prefs.tone === "neutral"
        ? "语气：中性——陈述事实与数据，少用评价词。"
        : "语气：温和——先肯定已有整理成果，再给建议，避免命令式措辞。",
    );
  }

  if (TAG_KINDS.includes(kind) && prefs.tagLanguage !== "zh") {
    lines.push("标签语言：英文——用小写英文短词（2–3 个单词以内），不要中英混排。");
  }

  if (MOVE_KINDS.includes(kind) && !prefs.suggestMoves) {
    lines.push("不要提出文件夹移动建议（用户已关闭移动建议）：跳过 propose_move，需要归类只写进总结。");
  }

  if (lines.length === 0) return null;
  return ["【用户产出偏好】", ...lines.map((line) => `- ${line}`)].join("\n");
}
