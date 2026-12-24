/**
 * Agent 产出偏好（批 4-B）：用户对「AI 写出来的东西长什么样」的口味。
 *
 * 与自动化开关（`AgentPrefs` 的 autoLintWeekly 等）分开：开关决定**做不做**，
 * 这里决定**做成什么样**。存同一份 `UserPref(scope="agent")` JSON 的 `writing` 子键，
 * 不新增表 / 迁移。
 *
 * 本文件是**纯模块**（无 prisma），客户端设置页与服务端提示词共用同一套
 * 枚举与默认值——标签文案、校验、注入规则只有一份。
 */

export const BRIEF_LENGTHS = ["short", "standard", "detailed"] as const;
export type BriefLength = (typeof BRIEF_LENGTHS)[number];

export const AGENT_TONES = ["concise", "neutral", "warm"] as const;
export type AgentTone = (typeof AGENT_TONES)[number];

export const TAG_LANGUAGES = ["zh", "en"] as const;
export type TagLanguage = (typeof TAG_LANGUAGES)[number];

export interface AgentWritingPrefs {
  /** 简报长度：短（3 条要点）/ 标准 / 详细（每项带背景与建议）。 */
  briefLength: BriefLength;
  /** 语气：简洁（结论先行）/ 中性 / 温和。 */
  tone: AgentTone;
  /** 标签语言：中文短词 / 英文小写。 */
  tagLanguage: TagLanguage;
  /** 是否允许「建议移动文件夹」（关掉后整理类任务不再提移动）。 */
  suggestMoves: boolean;
}

export const DEFAULT_WRITING_PREFS: AgentWritingPrefs = {
  briefLength: "standard",
  tone: "concise",
  tagLanguage: "zh",
  suggestMoves: true,
};

export const BRIEF_LENGTH_LABELS: Record<BriefLength, string> = {
  short: "简短短报",
  standard: "标准",
  detailed: "详细",
};

export const AGENT_TONE_LABELS: Record<AgentTone, string> = {
  concise: "简洁",
  neutral: "中性",
  warm: "温和",
};

export const TAG_LANGUAGE_LABELS: Record<TagLanguage, string> = {
  zh: "中文",
  en: "英文",
};

export function isBriefLength(value: unknown): value is BriefLength {
  return typeof value === "string" && (BRIEF_LENGTHS as readonly string[]).includes(value);
}

export function isAgentTone(value: unknown): value is AgentTone {
  return typeof value === "string" && (AGENT_TONES as readonly string[]).includes(value);
}

export function isTagLanguage(value: unknown): value is TagLanguage {
  return typeof value === "string" && (TAG_LANGUAGES as readonly string[]).includes(value);
}

/** 容错解析（坏值逐字段回落默认，不整份丢弃）。 */
export function parseWritingPrefs(value: unknown): AgentWritingPrefs {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    briefLength: isBriefLength(v.briefLength) ? v.briefLength : DEFAULT_WRITING_PREFS.briefLength,
    tone: isAgentTone(v.tone) ? v.tone : DEFAULT_WRITING_PREFS.tone,
    tagLanguage: isTagLanguage(v.tagLanguage)
      ? v.tagLanguage
      : DEFAULT_WRITING_PREFS.tagLanguage,
    suggestMoves: v.suggestMoves !== false,
  };
}

/** 是否与默认值一致（用于判断「要不要注入提示词」）。 */
export function isDefaultWritingPrefs(prefs: AgentWritingPrefs): boolean {
  return (
    prefs.briefLength === DEFAULT_WRITING_PREFS.briefLength &&
    prefs.tone === DEFAULT_WRITING_PREFS.tone &&
    prefs.tagLanguage === DEFAULT_WRITING_PREFS.tagLanguage &&
    prefs.suggestMoves === DEFAULT_WRITING_PREFS.suggestMoves
  );
}
