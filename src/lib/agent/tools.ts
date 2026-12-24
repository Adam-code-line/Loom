import type { AnyToolSpec } from "@/lib/extensions/types";

import type { ReadPolicy, RunLedger, ToolTask } from "./run-context";
import { createReadPolicy } from "./run-policy";
import { getRelatedTool, listDocsTool, readDocTool, searchDocsTool } from "./tools/read";
import { finishTool } from "./tools/finish";
import {
  proposeEditTool,
  proposeLinksTool,
  proposeMergeTool,
  proposeNewDocTool,
} from "./tools/propose-doc";
import {
  proposeMoveTool,
  proposeTagsTool,
  proposeWikiStructureTool,
} from "./tools/propose-meta";
import { FINISH_TOOL, TOOLS_BY_KIND } from "./types";

/**
 * Agent 工具面（docs/05-对话与Agent/Agent编排方案.md §5.4，A0 读面 + A1 提案面）。
 *
 * 与聊天工具**刻意分开**：这里不入全局 Registry（否则 /api/chat 的
 * listTools() 会把 list_docs / finish_task 一起发给聊天模型，污染对话的
 * 工具面）。任务工具的可见性由 TOOLS_BY_KIND 的子集决定（方案 §六：
 * 工具子集隔离是防跑偏的关键），每次任务运行现场构造、天然绑定任务身份。
 *
 * 实现按域拆到 `tools/read.ts`（读面）、`tools/propose-doc.ts`（文档提案）、
 * `tools/propose-meta.ts`（元数据 / 索引结构）、`tools/finish.ts`（收尾）；
 * 本文件只做组装与导出。运行态拆为只读 RunContext + 可变 RunLedger，读工具
 * 通过 ReadPolicy 感知预算收尾。
 */

export { FINISH_TOOL };
export type { ReadPolicy, RunLedger, RunContext, ToolTask } from "./run-context";
export { createRunLedger } from "./run-context";

/**
 * 构造本次任务允许的工具表（名字 → spec）。未实现的 kind 直接抛错（runner 会转成失败终态）。
 */
export function buildAgentTools(
  task: ToolTask,
  ledger: RunLedger,
  readPolicy: ReadPolicy = createReadPolicy(ledger),
): Map<string, AnyToolSpec> {
  const allowed = TOOLS_BY_KIND[task.kind];
  if (!allowed) {
    throw new Error(`任务类型 ${task.kind} 还没有工具子集（kind_not_implemented）`);
  }
  const all: AnyToolSpec[] = [
    listDocsTool(task),
    readDocTool(task, ledger, readPolicy),
    searchDocsTool(task),
    getRelatedTool(task),
    proposeNewDocTool(task, ledger),
    proposeMergeTool(task),
    proposeTagsTool(task),
    proposeMoveTool(task),
    proposeEditTool(task),
    proposeLinksTool(task),
    proposeWikiStructureTool(task),
    finishTool(task, ledger),
  ];
  return new Map(
    all
      .filter((t) => (allowed as readonly string[]).includes(t.name))
      .map((t) => [t.name, t]),
  );
}
