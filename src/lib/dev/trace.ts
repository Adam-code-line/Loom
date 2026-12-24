/**
 * 开发期「检索 / 编译」trace（批 6，dev-only 观测面板的数据源）。
 *
 * 为什么不用日志文件：日志面向运维（JSON 一行一条、按事件聚合），
 * 而开发时要回答的是「这次为什么只注入了 3 篇 / 这篇为什么没被编译」——
 * 需要**最近 N 次请求的形状**，且刷新即看。所以用进程内环形缓冲：
 *
 *   - 只在 dev（`NODE_ENV !== "production"`）或显式 `LOOM_TRACE=1` 时记录；
 *   - 只记结构与计数（query 截断、docId、字数、丢弃数），不记正文（§5.9 同一规矩）；
 *   - 环形缓冲固定 100 条，O(1) 写入，永不增长；
 *   - 多进程部署下各进程有一份，属于**排查工具**而不是审计日志。
 */

export interface RetrievalTrace {
  kind: "retrieval";
  at: number;
  /** 查询词（截断 80 字）。 */
  query: string;
  /** 注入模式（index / topic / chunk 组合）。 */
  mode: string;
  /** 编译知识层（索引 / 主题页）入选篇数。 */
  pages: number;
  /** 原始层入选篇数。 */
  rawDocs: number;
  /** 最终注入字符数。 */
  chars: number;
  /** 预算裁剪丢弃的片段 / 文档数。 */
  droppedChunks: number;
  droppedDocs: number;
  /** 入选文档 id（最多 20 个），便于直接打开对照。 */
  docIds: string[];
}

export interface CompileTrace {
  kind: "compile";
  at: number;
  /** 编译标签。 */
  tag: string;
  /** 触发原因（信号 / 手动 / 历史残留）。 */
  reason: string;
  /** 本次请求覆盖的文档数。 */
  docs: number;
  /** dispatched / deferred / canceled / skipped。 */
  outcome: string;
}

export type TraceEntry = RetrievalTrace | CompileTrace;

const MAX_TRACE_ENTRIES = 100;
const ring: TraceEntry[] = [];

export function traceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV !== "production" || env.LOOM_TRACE === "1";
}

/** 记一条 trace（未启用直接返回；失败绝不影响主流程）。 */
export function recordTrace(entry: Omit<RetrievalTrace, "at"> | Omit<CompileTrace, "at">): void {
  if (!traceEnabled()) return;
  ring.push({ ...entry, at: Date.now() } as TraceEntry);
  if (ring.length > MAX_TRACE_ENTRIES) ring.splice(0, ring.length - MAX_TRACE_ENTRIES);
}

/** 最近 N 条（新的在前）。 */
export function readTrace(limit = 50): TraceEntry[] {
  return ring.slice(-limit).reverse();
}

/** 仅测试用：清空缓冲，避免跨用例污染。 */
export function resetTrace(): void {
  ring.length = 0;
}
