import type { MascotState } from "./sprite";

/**
 * 鲁姆心情气泡文案（交互优化 I2，方案 §3.5）。
 *
 * 纯函数：按当前状态 + 页面区域给出候选短句，不读服务端、不调 LLM。
 * 文案原则：短（≤18 汉字）、只说情绪不推销功能、不催不内疚。
 */

export type MascotArea = "chat" | "docs" | "wiki" | "tasks" | "settings" | "other";

export const MOOD_MAX_CHARS = 18;

export const STATE_MOOD_LINES: Record<MascotState, readonly string[]> = {
  idle: [
    "今天也在认真发呆。",
    "你忙你的，我看着。",
    "这个小角落挺舒服的。",
    "呼——伸个懒腰。",
  ],
  listening: ["嗯，我在听。", "你说，我听着呢。", "输入框亮了，我醒着。"],
  thinking: ["在想了，别催呀。", "让我想想……", "思路还在路上。"],
  weaving: ["一针一针来。", "正在织，快好了。", "别急，线要理顺。"],
  celebrating: ["织好啦，收进茧里！", "这页终于织完了！", "漂亮，收工！"],
  error: ["线断了，不过还能接。", "有点卡住了，别急。", "没关系，重来一次。"],
  sleeping: ["呼……再睡一小会儿。", "嘘，我在打盹。", "唔……被叫醒啦？"],
};

/** 页面轻量点缀：只加少量句子，没匹配时回落到状态文案。 */
const AREA_MOOD_LINES: Partial<
  Record<MascotArea, Partial<Record<MascotState, readonly string[]>>>
> = {
  chat: {
    thinking: ["等我理一理思路。"],
    weaving: ["一块一块织给你看。"],
  },
  docs: {
    idle: ["这页织得挺密。"],
    weaving: ["字句在慢慢成形。"],
    celebrating: ["这页收进茧里了。"],
  },
  wiki: {
    idle: ["索引树又长了一点。"],
  },
  tasks: {
    idle: ["后台的活我看着呢。"],
  },
  settings: {
    idle: ["换色的时候我也在变。"],
  },
};

/** 从 pathname 派生页面区域（纯函数，前后端都能用）。 */
export function resolveMascotArea(pathname: string): MascotArea {
  if (pathname === "/c" || pathname.startsWith("/c/")) return "chat";
  if (pathname === "/docs/wiki" || pathname.startsWith("/docs/wiki/")) return "wiki";
  if (pathname === "/docs" || pathname.startsWith("/docs/")) return "docs";
  if (pathname === "/tasks" || pathname.startsWith("/tasks/")) return "tasks";
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "settings";
  return "other";
}

/** 当前状态 + 页面区域的候选短句：页面点缀在前，状态基础文案兜底。 */
export function moodLinesFor(state: MascotState, area: MascotArea): readonly string[] {
  const scoped = AREA_MOOD_LINES[area]?.[state] ?? [];
  return [...scoped, ...STATE_MOOD_LINES[state]];
}

/** 随机挑一句，避开上一条；rng 可注入，方便回归。 */
export function pickMoodLine(
  state: MascotState,
  area: MascotArea,
  prev: string | null,
  rng: () => number = Math.random,
): string {
  const lines = moodLinesFor(state, area);
  const pool = lines.length > 1 ? lines.filter((line) => line !== prev) : lines;
  const target = pool.length > 0 ? pool : lines;
  const index = Math.min(target.length - 1, Math.floor(rng() * target.length));
  return target[Math.max(0, index)];
}
