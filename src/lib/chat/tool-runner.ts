import { getTool } from "@/lib/extensions/registry";
import type { ToolCallRequest, ToolResult } from "@/lib/extensions/types";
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
 * 上限仍然是防呆，避免模型陷入循环调用。
 */
export const MAX_TOOL_STEPS = 4;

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
 */
export async function runTool(call: ToolCallRequest): Promise<ToolResult> {
  const tool = getTool(call.name);
  if (!tool) {
    return { text: `没有名为 ${call.name} 的工具。可用工具请参照系统提示词。` };
  }

  const parsed = tool.parameters.safeParse(call.args);
  if (!parsed.success) {
    return {
      text: `${call.name} 的参数校验失败：${describeIssues(parsed.error)}。请修正参数后重新调用。`,
    };
  }

  try {
    return await tool.execute(parsed.data);
  } catch (e) {
    // 工具自己炸了也不能带走整条流：把原因告诉模型，让它换个走法。
    const message = e instanceof Error ? e.message : String(e);
    return { text: `${call.name} 执行失败：${message}。可以换个方式继续回答。` };
  }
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
