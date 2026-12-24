import {
  AUTO_FILE_REPORT_DOC_KINDS,
  TASK_DEFINITIONS,
  type AutoFileReportDocKind,
  type TaskKind,
} from "./definitions";

/**
 * 简报 / 体检报告自动入库的范围（提案简化方案 §4.5 / 拍板 4）。
 *
 * 每个内置任务只放行自己的固定报告产物：`daily_brief` → `brief`，
 * `lint_audit` → `analysis`（由 `TaskDefinition.autoFileReport` 唯一来源派生）。
 * `custom`、`wiki_compile`、`inbox_triage` 与其它 `new_doc` 永远走逐条签收。
 */
export { AUTO_FILE_REPORT_DOC_KINDS };
export type { AutoFileReportDocKind };

export function isAutoFileableReport(
  taskKind: TaskKind,
  docKind: string | null | undefined,
): boolean {
  const expected = TASK_DEFINITIONS[taskKind]?.autoFileReport ?? null;
  return expected !== null && expected === docKind;
}

/** 是否固定报告任务（体检 / 简报）：即使预算提前耗尽，已落库的报告也让任务软着陆。 */
export function isReportTaskKind(taskKind: TaskKind): boolean {
  return (TASK_DEFINITIONS[taskKind]?.autoFileReport ?? null) !== null;
}
