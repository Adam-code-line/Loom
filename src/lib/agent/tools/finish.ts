import { z } from "zod";

import { prisma } from "@/lib/db";
import type { ToolSpec } from "@/lib/extensions/types";

import type { RunLedger, ToolTask } from "../run-context";
import { FINISH_TOOL } from "../types";

/** finish_task：任务收尾（必须调用）；proposalIds 必须是本任务真实创建过的提案。 */
export function finishTool(
  task: ToolTask,
  ledger: RunLedger,
): ToolSpec<{ summary: string; proposalIds: string[] }> {
  return {
    name: FINISH_TOOL,
    description:
      "任务收尾（必须调用）：summary 用一两句话说明你做了什么。proposalIds 只能填" +
      "本次任务真实创建过的提案 id；没有创建提案就传空数组。",
    parameters: z.object({
      summary: z.string().min(1).max(500),
      proposalIds: z.array(z.string().max(64)).max(50).default([]),
    }),
    execute: async (args) => {
      if (ledger.finish) {
        return { text: "任务已经收尾过了，不要再调用任何工具。" };
      }
      // 提案 id 必须属于本任务：编造的 id 在这里被拦下，模型有机会自愈。
      if (args.proposalIds.length > 0) {
        const owned = await prisma.agentProposal.findMany({
          where: { id: { in: args.proposalIds }, taskId: task.id },
          select: { id: true },
        });
        const known = new Set(owned.map((p) => p.id));
        const missing = args.proposalIds.filter((id) => !known.has(id));
        if (missing.length > 0) {
          return {
            text:
              `这些 proposalIds 不属于本任务：${missing.join("、")}。` +
              "不要编造提案 id——本次没有创建过提案就传空数组 []，然后重新调用 finish_task。",
          };
        }
      }
      ledger.finish = { summary: args.summary.trim(), proposalIds: args.proposalIds };
      return { text: "任务已收尾，可以结束。" };
    },
  };
}
