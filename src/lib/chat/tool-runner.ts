import { logEvent } from "@/lib/observability";
import { getTool } from "@/lib/extensions/registry";
import type {
  AnyToolSpec,
  ToolCallRequest,
  ToolExecContext,
  ToolResult,
} from "@/lib/extensions/types";
import type { ZodError } from "zod";

/**
 * 工具执行器。从 /api/chat 里抽出来，是为了让它能被单独验证——
 * 路由本身包在 ReadableStream 里，很难直接测。
 */

/**
 * 一轮回复里最多跑几步工具循环。
 *
 * 正常一步就够（emit_* 产完块即收工）。3 步是给"查询类工具"用的：
 * 查一次 → 拿结果 → 再决定要不要查第二次。
 *
 * 加到 4 是因为组件块的检索路径：describe_component（拿签名）→ emit_component（产出）= 2 步，
 * 而模型可能还想在同一轮里再产一张图表（任务：按签名获取策略 Phase 1）。
 *
 * 2026-12-09 加到 6（docs/05-对话与Agent/对话检索工具方案.md D8）：对话接入只读检索后，
 * 一条完整路径可能是 search_docs → read_doc → search_docs → read_doc，再留出
 * 块工具与收尾步。真正的成本护栏是单轮检索预算（retrieval-tools.ts），
 * 步数上限仍然只是防呆，避免模型陷入循环调用。
 */
export const MAX_TOOL_STEPS = 6;

/**
 * 执行一次工具调用。
 *
 * 关键设计：**参数校验失败不抛错，而是把错误当工具结果回传给模型。**
 * 模型给的参数经常写错（尤其嵌套结构）。抛错意味着这一轮直接废掉、用户只看到半句话；
 * 回传错误则给了它一次自愈的机会——它读得懂"data[0].成本 类型不对"这类提示，
 * 通常下一轮就能改对。这一步把"写错一次 = 这轮废了"变成"写错 → 自己重试"。
 *
 * 返回的 ToolResult 由调用方决定怎么用：
 *   - `block` → 序列化成围栏写进回复流
 *   - `text`  → 作为 tool 消息回传给模型，让它继续
 *
 * `lookup` 参数给 Agent 任务用（docs/05-对话与Agent/Agent编排方案.md §5.4）：任务工具有
 * 自己的子集（TOOLS_BY_KIND），不进全局 Registry——但校验、自愈与事件
 * 的语义与聊天工具完全一致，所以复用这一个执行器。
 */
export async function runTool(
  call: ToolCallRequest,
  ctx?: ToolExecContext,
  lookup: (name: string) => AnyToolSpec | undefined = getTool,
): Promise<ToolResult> {
  const tool = lookup(call.name);
  if (!tool) {
    logEvent("tool.call", { tool: call.name, outcome: "unknown_tool" });
    return { text: `没有名为 ${call.name} 的工具。可用工具请参照系统提示词。` };
  }

  const parsed = tool.parameters.safeParse(call.args);
  if (!parsed.success) {
    // 参数写错是最有价值的观测点：它说明"提示词教的形状"和"模型的理解"还差多少。
    logEvent("tool.call", {
      tool: call.name,
      outcome: "invalid_args",
      reason: describeIssues(parsed.error).slice(0, 120),
    });
    return {
      text: `${call.name} 的参数校验失败：${describeIssues(parsed.error)}。请修正参数后重新调用。`,
    };
  }

  try {
    const result = await tool.execute(parsed.data, ctx);
    logEvent("tool.call", {
      tool: call.name,
      outcome: "block" in result ? "block" : "text",
      ...blockFields(result),
    });
    return result;
  } catch (e) {
    // 工具自己炸了也不能带走整条流：把原因告诉模型，让它换个走法。
    const message = e instanceof Error ? e.message : String(e);
    logEvent("tool.call", {
      tool: call.name,
      outcome: "error",
      reason: message.slice(0, 120),
    });
    return { text: `${call.name} 执行失败：${message}。可以换个方式继续回答。` };
  }
}

/**
 * 从块结果里摘出可观测字段（只取类型，不取内容）。
 * component 块额外带上 blockKind —— 它才是"哪个组件被用上了"的答案。
 */
function blockFields(result: ToolResult): Record<string, unknown> {
  if (!("block" in result)) return {};
  const fields: Record<string, unknown> = { kind: result.block.kind };
  const payload = result.block.payload as { blockKind?: unknown } | null;
  if (payload && typeof payload.blockKind === "string") {
    fields.blockKind = payload.blockKind;
  }
  return fields;
}

/** 把 Zod 的报错压成一两句模型看得懂的话（字段名 + 原因，最多 4 条）。 */
export function describeIssues(error: ZodError): string {
  return error.issues
    .slice(0, 4)
    .map((issue) => {
      const path = issue.path.join(".");
      return path ? `${path} ${issue.message}` : issue.message;
    })
    .join("；");
}
