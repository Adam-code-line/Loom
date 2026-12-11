import { z } from "zod";
import { logEvent } from "@/lib/observability";
import { getBlock, registerTool } from "@/lib/extensions/registry";
import type { ToolSpec } from "@/lib/extensions/types";
import { describeComponentDoc, listComponentBlockEntries } from "./block-catalog";
import { describeIssues } from "./tool-runner";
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

/**
 * 递一块空白画板（docs/02-3D与世界块/画板方案.md §4.1 / §5）。
 *
 * 用途：你判断"这个东西**画出来**比打字更清楚"时——界面草图、流程关系、
 * 结构布局、涂鸦示意——递一块空画板让用户画，画完他会把图片发回来给你看。
 *
 * 刻意只留 invitation 一个参数：AI 直接生成画板元素是 P2（画板方案 §4.1），
 * 现在让模型手写 Excalidraw JSON 只会得到一堆坐标噪声。空白板 + 一句邀请语
 * 才是这个工具的正确用法。
 */
const emitWhiteboard: ToolSpec<{ invitation?: string }> = {
  name: "emit_whiteboard",
  description:
    "递一块空白画板给用户画画：当用户描述的东西（界面草图 / 流程 / 结构关系）画出来比打字更清楚时用。" +
    "invitation 写一句具体的邀请，告诉用户画什么、怎么开始。用户画完点「发给 AI」，图片会作为消息发回来。"
     + EMIT_TAIL,
  parameters: z.object({
    invitation: z
      .string()
      .max(300)
      .optional()
      .describe("邀请用户作画的一句话引导，例如「把登录页的布局画出来吧」"),
  }),
  execute: ({ invitation }) => ({
    block: { kind: "whiteboard", payload: { elements: "[]", invitation } },
  }),
};

/**
 * 组件块的**检索**工具：按需取签名。
 *
 * 配套的是提示词里那句"只有索引行、没有签名的 kind 先调这个工具"。
 * 没有它，模型遇到清单里"知道名字、不知道形状"的 kind 只能猜，而猜错是静默失效
 * （围栏退化成源码文本，服务端没有日志）。
 *
 * 返回 `text` 而不是 `block`：文字型结果会作为工具消息回传、循环自动续轮，
 * 模型下一步再调用 emit_component 产出。
 */
const describeComponent: ToolSpec<{ kinds: string[] }> = {
  name: "describe_component",
  description:
    "查看组件块（component 围栏）的完整 props 签名与一个能直接抄的示例。" +
    "当你想用某个组件、但组件清单里它只有索引行（没有 props：行）时，" +
    "必须先调这个工具拿到签名，不要凭名字猜 props。一次最多查 3 个。",
  parameters: z.object({
    kinds: z
      .array(z.string())
      .min(1)
      .max(3)
      .describe("组件清单里的 blockKind，例如 faq、pricing-card"),
  }),
  execute: ({ kinds }) => {
    // 观测点：查不到的 kind 说明模型在猜名字，或清单里缺了某个块。
    const unknown = kinds.filter((kind) => !getBlock(kind));
    logEvent("component.describe", {
      kinds: kinds.join(","),
      unknown: unknown.join(","),
      outcome: unknown.length === 0 ? "ok" : "has_unknown",
    });
    return { text: describeComponentDoc(kinds) };
  },
};

/**
 * 组件块的**产出**工具：把 props 交服务端校验并生成围栏。
 *
 * 为什么光有 describe 不够：拿到签名后模型还是要手写 component 围栏，
 * 抄错照样静默降级。走工具则进入与 emit_chart / emit_table 相同的可靠性等级——
 * 服务端校验、写错回传原因（模型自愈）、围栏由服务端生成、id 自动补齐。
 */
const emitComponent: ToolSpec<{
  blockKind: string;
  props: Record<string, unknown>;
}> = {
  name: "emit_component",
  description:
    "产出一个组件块（component 围栏）。blockKind 取组件清单里的值，" +
    "props 按 describe_component 返回的签名填。" +
    "服务端会用该块自己的 schema 校验 props，写错会把原因告诉你，改对再调一次。" +
    EMIT_TAIL,
  parameters: z.object({
    blockKind: z.string().describe("组件清单里的 blockKind"),
    props: z
      .record(z.string(), z.unknown())
      .describe("按签名填的 props；字段名与类型必须与签名一致"),
  }),
  execute: ({ blockKind, props }) => {
    const spec = getBlock(blockKind);
    if (!spec) {
      logEvent("component.emit", { blockKind, outcome: "unregistered" });
      return {
        text:
          `未注册的组件：${blockKind}。` +
          `当前已注册：${listComponentBlockEntries()
            .map((entry) => entry.kind)
            .join("、")}`,
      };
    }
    const parsed = spec.schema.safeParse(props);
    if (!parsed.success) {
      // 这是"签名有没有讲清楚"的直接度量：失败多 = 签名或示例没教明白。
      logEvent("component.emit", {
        blockKind,
        outcome: "invalid_props",
        reason: describeIssues(parsed.error).slice(0, 120),
      });
      return {
        text: `${blockKind} 的 props 校验失败：${describeIssues(parsed.error)}。请修正后重新调用。`,
      };
    }
    logEvent("component.emit", { blockKind, outcome: "ok" });
    return {
      block: {
        kind: "component",
        payload: { blockKind, props: parsed.data as Record<string, unknown> },
      },
    };
  },
};

export function registerBuiltinTools(): void {
  registerTool(emitChart);
  registerTool(emitTable);
  registerTool(emitForm);
  registerTool(emitWhiteboard);
  registerTool(describeComponent);
  registerTool(emitComponent);
}
