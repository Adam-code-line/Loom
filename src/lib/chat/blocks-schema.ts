import { z } from "zod";

/**
 * 块协议：5 类 Zod discriminated union。
 *
 *   - 每类 schema 描述"一段 ```fence``` 围栏里的 JSON 负载"应该长什么样。
 *   - BlockScheduler 按 kind 路由到对应渲染器（components/render/*）。
 *   - 扩展块（component / artifact）通过 blockKind 二次查 Registry，调用 BlockSpec.render。
 *
 * 为什么用 discriminated union？
 *   - 解析阶段：safeParse 一把过，校验失败的 fence 自动降级为 markdown 文本。
 *   - 类型阶段：switch (block.kind) 能自动收窄到对应负载，渲染器不需要再 cast。
 *   - 协议稳定：新增块类型 = 新 union 成员 + 新 renderer + 新 BlockSpec，三处对齐即可。
 */

// === 1. markdown 块 ===
// 默认块：未被任何 ```fence``` 包裹的文本片段都视为 markdown。
export const MarkdownBlockSchema = z.object({
  kind: z.literal("markdown"),
  id: z.string(),
  source: z.string(),
});

/**
 * 同上：markdown 的内容部分（只有 source）。
 *
 * 供"对话里就地编辑"用——用完整 schema 的话表单里会多出 kind / id 两个
 * 不该被用户改的字段。describe 写长是为了让检视器把它渲染成多行 textarea，
 * 否则一整段 Markdown 会被塞进单行输入框。
 */
export const MarkdownPayloadSchema = z.object({
  // describe 要写够长（> 60 字）：zodToFields 靠它判断该用 textarea 还是单行输入，
  // 短了的话一整段正文会被塞进单行输入框，根本没法改。
  source: z
    .string()
    .describe(
      "Markdown 正文：支持标题、列表、表格、代码块与行内代码，可以写多行；这一段会原样渲染在对话里，改完会写回消息原文，下一轮 AI 看到的也是改后的内容。",
    ),
});

// === 2. component 块 ===
// 白名单 React 组件 + props；blockKind 引用 BlockSpec.kind，render 由 BlockSpec 提供。
export const ComponentBlockSchema = z.object({
  kind: z.literal("component"),
  id: z.string(),
  blockKind: z.string(),
  props: z.record(z.string(), z.any()).default({}),
});

// === 3. chart 块 ===
// 自写 SVG 4 类图表（折 / 柱 / 饼 / 雷达），不依赖 recharts，体积零成本。
// - 折 / 柱：xKey + yKeys[]
// - 饼：nameKey + valueKey
// - 雷达：yKeys[] + data.length === 维度数
/**
 * chart 的"内容部分"（不含 kind / id）。
 *
 * 为什么要单独拆一份：工件里的区块节点是 `{ id, kind, props }`，
 * props 里不该再出现协议层的 kind / id，否则检视器会把它们当可编辑字段列出来。
 * 注册到 Registry 的 BlockSpec.schema 用这份，解析围栏时才用下面那份完整 schema。
 */
const chartPayloadShape = {
  chartType: z.enum(["line", "bar", "pie", "radar"]),
  title: z.string().optional(),
  data: z.array(z.record(z.string(), z.any())),
  xKey: z.string().optional(),
  yKeys: z.array(z.string()).optional(),
  nameKey: z.string().optional(),
  valueKey: z.string().optional(),
};
export const ChartPayloadSchema = z.object(chartPayloadShape);

export const ChartBlockSchema = z.object({
  kind: z.literal("chart"),
  id: z.string(),
  ...chartPayloadShape,
});

// === 4. canvas 块 ===
// 自绘指令列表：rect / circle / line / text / arrow。
// 坐标原点在左上，单位为 px；width / height 决定 viewBox。
export const CanvasOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("rect"),
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number(),
    fill: z.string().optional(),
    stroke: z.string().optional(),
  }),
  z.object({
    op: z.literal("circle"),
    cx: z.number(),
    cy: z.number(),
    r: z.number(),
    fill: z.string().optional(),
    stroke: z.string().optional(),
  }),
  z.object({
    op: z.literal("line"),
    x1: z.number(),
    y1: z.number(),
    x2: z.number(),
    y2: z.number(),
    stroke: z.string().optional(),
  }),
  z.object({
    op: z.literal("text"),
    x: z.number(),
    y: z.number(),
    text: z.string(),
    size: z.number().default(14),
    fill: z.string().optional(),
  }),
  z.object({
    op: z.literal("arrow"),
    x1: z.number(),
    y1: z.number(),
    x2: z.number(),
    y2: z.number(),
    stroke: z.string().optional(),
  }),
]);
/** 同上：canvas 的内容部分，供工件区块 / 检视器使用。 */
const canvasPayloadShape = {
  width: z.number().default(640),
  height: z.number().default(360),
  ops: z.array(CanvasOpSchema),
};
export const CanvasPayloadSchema = z.object(canvasPayloadShape);

export const CanvasBlockSchema = z.object({
  kind: z.literal("canvas"),
  id: z.string(),
  ...canvasPayloadShape,
});

// === 5. table 块 ===
/**
 * 表格：多字段明细数据的落地形态。
 *
 * 为什么要有它——Markdown 也能画表格，但那种表是**死的**：
 *   - 不能排序（"哪个最高"要用户自己扫一遍）
 *   - 不能点某一行追问（而"这一行为什么是这个值"正是最高频的追问）
 *   - 不能就地改数据（Markdown 表改完不会回到对话上下文里）
 * 另外 Markdown 表在流式输出时很容易露出来半张，围栏块则是等 JSON 完整才渲染。
 */
const tablePayloadShape = {
  title: z.string().optional(),
  caption: z.string().optional().describe("表下一行小字，写口径 / 单位 / 数据来源"),
  /**
   * 列顺序。省略时从 data 的 key 推导。
   *
   * 刻意做成选填：多给一个必填字段，模型就多一次写错的机会，
   * 而"列的顺序"从 data 里推导已经够用——它真正有用的场景是
   * "只想展示其中几列"或"列的顺序和 data 里的 key 顺序不一致"。
   */
  columns: z.array(z.string()).optional(),
  // 与 chart 的 data 同型（zodToFields 对它退化成 JSON 编辑器）：
  // 值域是标量，表格渲染器按 number / 其它分别右对齐与排序。
  data: z.array(z.record(z.string(), z.any())),
};
export const TablePayloadSchema = z.object(tablePayloadShape);

export const TableBlockSchema = z.object({
  kind: z.literal("table"),
  id: z.string(),
  ...tablePayloadShape,
});

// === 6. form 块 ===
/**
 * 表单：把"用户要提供的结构化信息"变成界面。
 *
 * 这是"对话不局限于文本"里**输入**那一半——此前块只能由 AI 输出，
 * 用户唯一能做的就是打字。有了表单，AI 可以递上一组选项让用户点，
 * 用户点完的结果以一条用户消息回到对话里（见 FormBlock 的 ask 回路）。
 *
 * 字段类型刻意只留四种（text / number / choice / boolean）：
 * 类型越多模型越容易写错、渲染器越难覆盖，而这四种已能表达绝大多数"要用户补的信息"。
 */
export const FormFieldSchema = z.object({
  key: z.string().describe("字段名，提交时作为该项的标识"),
  label: z.string().describe("给用户看的标签"),
  type: z.enum(["text", "number", "choice", "boolean"]),
  /** choice 必填：可选项列表。 */
  options: z.array(z.string()).optional(),
  placeholder: z.string().optional(),
  required: z.boolean().optional(),
});

const formPayloadShape = {
  title: z.string().optional(),
  description: z.string().optional().describe("表单上方的说明，写清楚填了之后会怎样"),
  fields: z.array(FormFieldSchema),
  submitLabel: z.string().optional().describe("提交按钮文案，默认「提交」"),
};
export const FormPayloadSchema = z.object(formPayloadShape);

export const FormBlockSchema = z.object({
  kind: z.literal("form"),
  id: z.string(),
  ...formPayloadShape,
});

// === 7. artifact 块 ===
// 与 component 同源，语义上代表"完整落地页片段"（hero / pricing / footer 等）。
// 渲染时被 ArtifactBlock 包一层边框 + 标签，让用户在对话里一眼能看出"这一段可以单独精修"。
export const ArtifactBlockSchema = z.object({
  kind: z.literal("artifact"),
  id: z.string(),
  blockKind: z.string(),
  payload: z.record(z.string(), z.any()).default({}),
});

export const BlockSchema = z.discriminatedUnion("kind", [
  MarkdownBlockSchema,
  ComponentBlockSchema,
  ChartBlockSchema,
  CanvasBlockSchema,
  TableBlockSchema,
  FormBlockSchema,
  ArtifactBlockSchema,
]);

export type Block = z.infer<typeof BlockSchema>;
export type MarkdownBlockT = z.infer<typeof MarkdownBlockSchema>;
export type ComponentBlockT = z.infer<typeof ComponentBlockSchema>;
export type ChartBlockT = z.infer<typeof ChartBlockSchema>;
export type CanvasBlockT = z.infer<typeof CanvasBlockSchema>;
export type TableBlockT = z.infer<typeof TableBlockSchema>;
export type TablePayloadT = z.infer<typeof TablePayloadSchema>;
export type FormBlockT = z.infer<typeof FormBlockSchema>;
export type FormPayloadT = z.infer<typeof FormPayloadSchema>;
export type FormFieldT = z.infer<typeof FormFieldSchema>;
export type ChartPayloadT = z.infer<typeof ChartPayloadSchema>;
export type CanvasPayloadT = z.infer<typeof CanvasPayloadSchema>;
export type ArtifactBlockT = z.infer<typeof ArtifactBlockSchema>;
export type CanvasOp = z.infer<typeof CanvasOpSchema>;