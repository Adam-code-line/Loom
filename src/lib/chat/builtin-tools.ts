import { registerTool } from "@/lib/extensions/registry";
import type { ToolSpec } from "@/lib/extensions/types";
import {
  ChartPayloadSchema,
  FormPayloadSchema,
  TablePayloadSchema,
} from "@/lib/chat/blocks-schema";
import type {
  ChartPayloadT,
  FormPayloadT,
  TablePayloadT,
} from "@/lib/chat/blocks-schema";

/**
 * 内置工具：块从"模型手写 JSON"变成"工具产出"。
 *
 * 这三条 emit_* 做的事看起来很薄（只是把参数原样包成一个块），
 * 但它们把块产出的**可靠性**从模型身上挪到了服务端：
 *
 *   - 以前：模型要在正文里手写一段围栏 JSON。于是经常出现三类问题——
 *     写坏 JSON（解析失败 → 退化成一段源码文本）、漏 kind / id（解析失败）、
 *     干脆忘了写围栏（把裸 JSON 贴在正文里，用户看到的就是一坨配置）。
 *   - 现在：模型只填结构化参数（有 JSON Schema 约束、有服务端 Zod 校验），
 *     围栏由服务端生成（一定合法、格式稳定、id 齐全）。
 *
 * 参数校验失败时**不报错中断**，而是把错误当成工具结果回传给模型
 * （见 /api/chat）：模型看得懂"data 缺少必填字段"这种提示，通常会自己改对。
 * 这一条把"一次写坏 = 这轮废了"变成"写坏 → 自己重试"。
 *
 * 扩展方式：在 src/extensions/tools/ 下 `registerTool({...})` 即可，
 * 工具会自动出现在给模型的清单里，也会自动进入 /api/chat 的执行循环。
 */

/** 每个 emit 工具的通用说明尾巴：调用后本轮就结束，话要提前说完。 */
const EMIT_TAIL =
  "调用后服务端会立即产出这个块并结束本轮回复，所以要说的话请在调用之前写完。";

const emitChart: ToolSpec<ChartPayloadT> = {
  name: "emit_chart",
  description:
    `画一张数据图表（折线 / 柱状 / 饼图 / 雷达）。看趋势、做少量数值对比时用。${EMIT_TAIL}`,
  parameters: ChartPayloadSchema,
  execute: (args) => ({
    block: { kind: "chart", payload: args as Record<string, unknown> },
  }),
};

const emitTable: ToolSpec<TablePayloadT> = {
  name: "emit_table",
  description:
    `输出一张明细数据表，可排序、可点击某一行追问。字段超过 3 个或需要逐行对比明细时用（图表看趋势，表格看明细）。${EMIT_TAIL}`,
  parameters: TablePayloadSchema,
  execute: (args) => ({
    block: { kind: "table", payload: args as Record<string, unknown> },
  }),
};

const emitForm: ToolSpec<FormPayloadT> = {
  name: "emit_form",
  description:
    `递一张表单给用户填：需要用户提供选项 / 数字 / 简短说明时用，比反问一大段话等他打字更好。${EMIT_TAIL}`,
  parameters: FormPayloadSchema,
  execute: (args) => ({
    block: { kind: "form", payload: args as Record<string, unknown> },
  }),
};

export function registerBuiltinTools(): void {
  registerTool(emitChart);
  registerTool(emitTable);
  registerTool(emitForm);
}
