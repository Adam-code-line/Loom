/**
 * 任务事件时间线（docs/05-对话与Agent/任务对话与对话内任务交互方案.md P2）。
 *
 * 纯映射层：把 runner 每一步的工具名翻译成一句人话，供 `AgentTaskEvent.summary`
 * 落库、对话任务卡按时间线展示。只写动作与步号，不写工具入参 / 文档正文
 * （可观测性口径：只记结构与原因，不记内容）。
 */

export const TASK_EVENT_TYPES = ["step", "finish"] as const;
export type TaskEventType = (typeof TASK_EVENT_TYPES)[number];

/** 单条事件摘要上限：一行能读完，避免模型异常时把正文写进时间线。 */
export const MAX_TASK_EVENT_SUMMARY = 240;

const TOOL_ACTION_LABELS: Record<string, string> = {
  list_docs: "翻阅文档清单",
  search_docs: "检索相关文档",
  read_doc: "阅读文档",
  get_related: "查找相关文档",
  propose_new_doc: "起草新文档",
  propose_merge: "起草合并建议",
  propose_tags: "整理标签建议",
  propose_move: "整理移动建议",
  propose_edit: "起草修改建议",
  propose_links: "整理双链建议",
  propose_wiki_structure: "整理索引结构建议",
  finish_task: "收尾",
};

export function isTaskEventType(value: unknown): value is TaskEventType {
  return (
    typeof value === "string" &&
    (TASK_EVENT_TYPES as readonly string[]).includes(value)
  );
}

/** 一步工具调用 → 人话摘要（同一工具重复调用只报一次；未知工具原样保留）。 */
export function summarizeStepEvent(
  step: number,
  toolNames: readonly string[],
): string {
  if (toolNames.includes("finish_task")) {
    return `第 ${step} 步 · 收尾提交`;
  }
  const unique = [...new Set(toolNames.filter((name) => name.length > 0))];
  if (unique.length === 0) {
    return `第 ${step} 步 · 整理思路`;
  }
  const labels = unique.map((name) => TOOL_ACTION_LABELS[name] ?? name);
  return `第 ${step} 步 · ${labels.join("、")}`;
}

/** 截断到单行上限（去掉换行，避免破坏时间线排版）。 */
export function clampTaskEventSummary(summary: string): string {
  const oneLine = summary.replace(/\s+/g, " ").trim();
  return oneLine.length > MAX_TASK_EVENT_SUMMARY
    ? `${oneLine.slice(0, MAX_TASK_EVENT_SUMMARY - 1)}…`
    : oneLine;
}
