import { z } from "zod";

import { registerTool } from "@/lib/extensions/registry";
import type { ToolSpec } from "@/lib/extensions/types";
import { logEvent } from "@/lib/observability";

import { attachTaskToConversation } from "./conversation-link";
import { createAgentTask } from "./queue";
import { DEFAULT_GOALS, KIND_LABELS, TASK_KINDS, type TaskKind, type TaskScope } from "./types";

/**
 * dispatch_task：对话层的任务派发入口（docs/05-对话与Agent/Agent编排优化建议.md §3.3，B1）。
 *
 * 与 wiki_upsert 同一取舍：这不是任务工具（任务工具由 buildAgentTools 现场
 * 构造、不进 Registry），而是**聊天工具**——让"一句话派任务"能落在用户主路径上。
 * execute 依赖 prisma，所以独立成模块、只在服务端入口显式注册（避免进客户端 bundle）。
 *
 * 参数刻意只留 kind + 粗粒度 scope：模型拿不准用户想做什么时应当先追问，
 * 不要把猜测落成一个真实任务（提示词里写死这条纪律）。
 */

const dispatchTaskTool: ToolSpec<{
  kind: TaskKind;
  goal?: string;
  folderId?: string;
  tag?: string;
  sinceDays?: number;
  inboxOnly?: boolean;
  docIds?: string[];
}> = {
  name: "dispatch_task",
  description:
    "把一件整理工作派给后台 Agent 任务队列（不在本轮对话里执行，也不会直接改文档）。" +
    "当用户说「整理收件箱 / 文档体检 / 今日简报 / 编译主题页 / 整理索引结构 / 把库里的 X 整理成主题页」时调用。" +
    "参数只传 kind 与粗粒度 scope；**拿不准用户意图就先追问，不要猜**。" +
    "派发后任务在后台跑，会以任务卡显示在本对话里；完成后产出以提案形式待签收，把「已派发 + 可在任务卡查看并签收」转告用户即可。" +
    "在任务对话里用户改要求时，可再次调用生成本会话的跟进任务（旧任务的提案不自动作废）；提案签收 / 拒绝只能由用户操作，不要代签。",
  parameters: z.object({
    kind: z.enum(TASK_KINDS).describe(
      "任务类型：inbox_triage 收件箱整理 / lint_audit 文档体检 / daily_brief 每日简报 / wiki_compile 主题页编译 / wiki_organize 整理索引结构 / custom 自定义",
    ),
    goal: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .optional()
      .describe("自定义目标。kind=custom 时必填；其余可省略（用该类型的默认目标）"),
    folderId: z.string().max(64).optional().describe("可选：限定文件夹 id"),
    tag: z.string().max(24).optional().describe("可选：限定标签"),
    sinceDays: z.number().int().min(1).max(365).optional().describe("可选：只看近 N 天更新的文档"),
    inboxOnly: z.boolean().optional().describe("可选：只看收件箱草稿"),
    docIds: z.array(z.string().max(64)).max(20).optional().describe("可选：限定到这些文档"),
  }),
  execute: async (args, ctx) => {
    if (!ctx?.ownerId) {
      return { text: "当前环境无法派发任务（缺少用户身份）。请不要再次调用。" };
    }
    if (args.kind === "custom" && !args.goal?.trim()) {
      return {
        text: "custom 任务需要 goal 描述要做什么。请先问清用户的目标，再调用 dispatch_task。",
      };
    }

    const scope: TaskScope = {};
    if (args.folderId) scope.folderId = args.folderId;
    if (args.tag) scope.tag = args.tag;
    if (args.sinceDays) scope.sinceDays = args.sinceDays;
    if (args.inboxOnly) scope.inboxOnly = true;
    if (args.docIds?.length) scope.docIds = args.docIds;

    const goal = args.goal?.trim() || DEFAULT_GOALS[args.kind] || "";
    try {
      const task = await createAgentTask({
        ownerId: ctx.ownerId,
        kind: args.kind,
        goal,
        scope,
        trigger: "manual",
        source: "chat",
      });
      // 已有会话里派发：把当前会话标成任务对话并回绑任务；/c/new 首轮没有
      // conversationId，由消息同步按 Message.meta.task 兜底回绑。
      if (ctx.conversationId) {
        try {
          await attachTaskToConversation({
            ownerId: ctx.ownerId,
            conversationId: ctx.conversationId,
            taskId: task.id,
          });
        } catch (e) {
          // 绑定失败不影响任务本身：消息同步仍会按 task meta 回填。
          logEvent("conversation.task_link", {
            outcome: "failed",
            taskId: task.id.slice(0, 8),
            reason: e instanceof Error ? e.message.slice(0, 120) : "unknown",
          });
        }
      }
      return {
        text:
          `已派发「${KIND_LABELS[args.kind]}」任务（任务号 ${task.id.slice(0, 8)}），后台运行中。` +
          "完成后会在对话的任务卡里显示进度与待签收提案，可直接在任务卡里签收；你也可以继续在这里问别的问题。",
        meta: {
          taskId: task.id,
          kind: args.kind,
          label: KIND_LABELS[args.kind],
          goal,
        },
      };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return {
        text: `派发失败：${message.slice(0, 160)}。把原因如实告诉用户即可，不要重试。`,
      };
    }
  },
};

let registered = false;

/** 服务端入口调用（幂等：Registry 同名重复注册会有覆盖告警，这里挡掉）。 */
export function registerAgentTool(): void {
  if (registered) return;
  registered = true;
  registerTool(dispatchTaskTool);
}
