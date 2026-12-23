import type { TaskKind } from "./types";

/**
 * 简报 / 体检报告自动入库的范围（提案简化方案 §4.5 / 拍板 4）。
 *
 * 每个内置任务只放行自己的固定报告产物：`daily_brief` → `brief`，
 * `lint_audit` → `analysis`。`custom`、`wiki_compile`、`inbox_triage` 与
 * 其它 `new_doc` 永远走逐条签收。
 */
export const AUTO_FILE_REPORT_DOC_KINDS = ["brief", "analysis"] as const;
export type AutoFileReportDocKind = (typeof AUTO_FILE_REPORT_DOC_KINDS)[number];

const AUTO_FILE_REPORT_DOC_KIND: Record<TaskKind, AutoFileReportDocKind | null> = {
  daily_brief: "brief",
  lint_audit: "analysis",
  inbox_triage: null,
  wiki_compile: null,
  wiki_organize: null,
  custom: null,
};

export function isAutoFileableReport(
  taskKind: TaskKind,
  docKind: string | null | undefined,
): boolean {
  const expected = AUTO_FILE_REPORT_DOC_KIND[taskKind];
  return expected !== null && expected === docKind;
}

/** 是否固定报告任务（体检 / 简报）：即使预算提前耗尽，已落库的报告也让任务软着陆。 */
export function isReportTaskKind(taskKind: TaskKind): boolean {
  return AUTO_FILE_REPORT_DOC_KIND[taskKind] !== null;
}
