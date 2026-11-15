import { z } from "zod";

import {
  VOXEL_KEY_RE,
  VOXEL_MAX_LAYERS,
  VOXEL_MAX_LAYER_CHARS,
  VOXEL_MAX_TOTAL,
  countVoxels,
} from "./voxel";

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
 *   - 协议稳定：新增块类型 = 新 union 成员 + 新 renderer + 新 BlockSpec + blocks-parser
 *     的 SUPPORTED_KINDS 准入，**四处对齐**（2026-11-06 scene3d 实施时发现 parser 清单
 *     漏加会让围栏退化成源码文本——schema 层全绿也拦不住，由文档侧回归抓出）。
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

// === 8. scene3d 块 ===
/**
 * 三维场景：AI 用**有限原语**声明一个可旋转缩放的 3D 场景（方案见
 * `docs/Three.js三维能力方案.md`）。
 *
 * 最关键的决策是"AI 只声明、不写代码"：
 *   - 几何体是枚举而不是任意 mesh——Zod 校验得了枚举，校验不了代码；
 *   - 校验失败照旧退化为源码文本（blocks-parser 的统一降级）；
 *   - payload 自包含、无外部资源引用，"存为文档"后照常渲染（定稿即断开）。
 *
 * objects 上限 64：既防失控输出，也防移动端渲染压力。
 */
const vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

export const Scene3dObjectSchema = z.object({
  name: z.string().max(40).optional().describe("对象名：点击它向 AI 追问时会带上这个名字"),
  geometry: z.enum(["box", "sphere", "cylinder", "cone", "torus", "knot", "plane"]),
  params: z
    .record(z.string(), z.number())
    .optional()
    .describe(
      "几何体参数，按 geometry 给：box 用 width/height/depth；sphere 用 radius；cylinder 用 radiusTop/radiusBottom/height；cone 用 radius/height；torus 用 radius/tube；knot 用 radius/tube；plane 用 width/height（可选 segmentsX/segmentsY 细分网格；配 wave 动画时另给 waveAmp/waveFreq）。省略的字段用默认值。",
    ),
  position: vec3Schema.optional().describe("位置 [x, y, z]，默认原点"),
  rotation: vec3Schema.optional().describe("旋转 [x, y, z]，单位弧度"),
  scale: z.number().positive().optional().describe("整体缩放，默认 1"),
  color: z
    .string()
    .max(24)
    .optional()
    .describe("颜色：调色板名（brand、neutral-0 到 neutral-900）或 6 位 hex；省略时按序号取中性灰阶系列色"),
  opacity: z.number().min(0.05).max(1).optional().describe("不透明度 0.05~1，默认不透明"),
  wireframe: z.boolean().optional().describe("线框模式，适合表现结构关系"),
  solid: z
    .boolean()
    .optional()
    .describe(
      "碰撞障碍：true 时玩家会被它的 XZ 投影挡住（只在配了 controls 的可玩场景里生效）。地面（plane）不要标 solid",
    ),
  animation: z
    .union([
      z.enum(["spin", "float", "orbit", "wave"]),
      // 数组形式：动画可组合（如 ["orbit", "spin"] 边公转边自旋）。
      // orbit 只动 x/z、float 只动 y、spin 只动 rotation.y，三者天然正交；
      // wave 是 plane 专属的整面顶点位移，与其余动画正交。
      z.array(z.enum(["spin", "float", "orbit", "wave"])).min(1).max(3),
    ])
    .optional()
    .describe(
      "动画，单值或数组组合：spin 自旋；float 上下浮动（多对象浮动时相位由位置决定，自动形成波状起伏）；orbit 绕原点公转（需要先设好 position）；wave 织面波动（plane 专属，整面按 params 的 waveAmp/waveFreq 径向正弦起伏，需给 plane 配 segmentsX/segmentsY 细分）。如 [\"orbit\",\"spin\"] 边公转边自旋",
    ),
});

// === 8b. 体素结构（scene3d 的宏观原语，方案 docs/scene3d体素结构扩展方案.md）===
/**
 * Minecraft 式方块堆叠：AI 写"每层的字符画 + 字符→颜色的图例"，
 * 坐标由字符位置自动算出——数学错误在结构上不可能发生。
 * 结构级上限在 superRefine 拦（层数/总方块数）；行尾短缺、图例外字符
 * 等局部小错由渲染层的宽容展开吃掉（见 src/lib/chat/voxel.ts）。
 */
export const VoxelStructureSchema = z.object({
  name: z.string().max(40).optional().describe("结构名：点击材料追问与文字摘要会用"),
  origin: vec3Schema
    .optional()
    .describe("结构原点 [x, y, z]，默认场景原点；方块坐标 = origin + 网格序号 × cellSize"),
  cellSize: z.number().positive().optional().describe("单块边长，默认 0.5"),
  legend: z
    .record(
      z.string().regex(VOXEL_KEY_RE, "图例键必须是单个字母或数字（\".\" 保留作空位）"),
      z.string().max(24),
    )
    .describe("图例：字符 → 调色板名（brand、neutral-0~900 或 6 位 hex）。\".\" 是保留的空位记号，不能作图例键"),
  names: z
    .record(z.string().regex(VOXEL_KEY_RE), z.string().max(20))
    .optional()
    .describe("字符 → 中文名：同材料方块作为一组被点击追问与检索，写宏观部件名（主塔、城墙），不要逐块命名"),
  layers: z
    .array(z.string().max(VOXEL_MAX_LAYER_CHARS))
    .min(1)
    .max(VOXEL_MAX_LAYERS)
    .describe(
      "自下而上的每一层：每层一行字符串，行内每字符一个方块（\".\" 为空位），行与行之间用 \\n 分隔。方块坐标由字符位置自动算出，不要写坐标",
    ),
});

// === 8c. 可玩场景（scene3d 的交互扩展，方案 docs/游戏块能力方案.md G1）===
/**
 * 游戏块 = scene3d + controls：世界是数据、规则是参数、引擎在渲染器里
 * （schema 不写一行游戏逻辑，逻辑在 scene3d 渲染器的确定性引擎中）。
 *
 * G1 取舍：
 *   - move 只收 wasd / arrows：两种键盘布局渲染器都支持，schema 只是声明；
 *     joystick（触屏）等 G2 实现了再进枚举——**schema 不撒谎**。
 *   - 碰撞是 XZ 平面的圆-AABB（对象投影 + solid 标记），不引物理引擎。
 */
export const Scene3dControlsSchema = z.object({
  move: z
    .enum(["wasd", "arrows"])
    .default("wasd")
    .describe("输入方式声明：wasd（默认）或方向键；两种键盘布局渲染器都支持"),
  camera: z
    .enum(["topdown", "follow"])
    .default("topdown")
    .describe("相机：topdown 高俯视跟随（看清全局）/ follow 低角度第三人称跟随"),
  speed: z
    .number()
    .min(0.5)
    .max(20)
    .default(4)
    .describe("移速（单位/秒）：1~4 走路，6~10 跑动"),
  bounds: z
    .number()
    .min(2)
    .max(200)
    .optional()
    .describe("活动半径（XZ，以原点为中心）：玩家出不了这个圈；不写则不限"),
});

export const Scene3dPlayerSchema = z.object({
  geometry: z.enum(["box", "sphere", "cylinder"]).default("sphere"),
  params: z
    .record(z.string(), z.number())
    .optional()
    .describe(
      "几何体参数：sphere 用 radius（默认 0.45）；box 用 width/height/depth；cylinder 用 radius/height",
    ),
  position: vec3Schema
    .optional()
    .describe("出生点 [x, y, z]，默认原点；y 只影响视觉高度，移动发生在 XZ 平面"),
  color: z.string().max(24).optional().describe("颜色：调色板名或 6 位 hex，默认 brand"),
});

const scene3dPayloadShape = {
  caption: z.string().optional().describe("场景下方一行说明，写清视角与各对象含义"),
  camera: z
    .object({
      position: vec3Schema.describe("相机位置 [x, y, z]"),
      target: vec3Schema.optional().describe("相机注视点，默认原点"),
    })
    .optional()
    .describe("不写时按场景内容自动取景，多数场景可以省略"),
  autoRotate: z.boolean().optional().describe("是否自动缓慢旋转，默认否"),
  // objects 放宽为可空：纯体素场景（只有 voxelStructures）不必凑几何体。
  objects: z
    .array(Scene3dObjectSchema)
    .max(64)
    .default([])
    .describe("几何体对象列表（≤64 个）；纯体素场景可省略或给空数组"),
  voxelStructures: z
    .array(VoxelStructureSchema)
    .max(2)
    .superRefine((arr, ctx) => {
      const total = arr.reduce((acc, s) => acc + countVoxels(s), 0);
      if (total > VOXEL_MAX_TOTAL) {
        ctx.addIssue({
          code: "custom",
          message: `体素总方块数 ${total} 超过上限 ${VOXEL_MAX_TOTAL}`,
        });
      }
    })
    .optional()
    .describe(
      "体素结构（Minecraft 式方块堆叠）：建筑、像素图、晶格这类大量同质方块组成的宏观结构用它，最多 2 个、合计 ≤4096 块；多个结构并用时 layers 各自是局部网格，用 origin 摆放相对位置（如两座建筑并排）",
    ),
  controls: Scene3dControlsSchema.optional().describe(
    "交互控制：给了它，场景就是**可玩的小游戏**——WASD/方向键移动玩家，solid 障碍挡路。纯展示场景（教学演示、结构展示）不要给 controls",
  ),
  player: Scene3dPlayerSchema.optional()
    .describe("玩家角色（可操控）；配了 controls 但没写 player 时默认一个小球（brand 色）"),
};
export const Scene3dPayloadSchema = z
  .object(scene3dPayloadShape)
  .superRefine((p, ctx) => {
    if (p.objects.length === 0 && (p.voxelStructures?.length ?? 0) === 0) {
      ctx.addIssue({ code: "custom", message: "objects 与 voxelStructures 至少给一个" });
    }
    // 出生点必须在活动半径内：否则玩家一开场就贴在圈上，体验是坏的——
    // 这种"参数自相矛盾"在 schema 层拦住，比运行时悄悄钳制更诚实。
    if (p.controls?.bounds && p.player?.position) {
      const [x, , z] = p.player.position;
      if (Math.hypot(x, z) > p.controls.bounds) {
        ctx.addIssue({
          code: "custom",
          message: `player 出生点 (x=${x}, z=${z}) 超出 controls.bounds=${p.controls.bounds}`,
        });
      }
    }
  });

export const Scene3dBlockSchema = z.object({
  kind: z.literal("scene3d"),
  id: z.string(),
  ...scene3dPayloadShape,
});

// === 9. source 块 ===
/**
 * 引用来源（docs/上下文系统设计.md §5.3）：模型回答引用了用户文档时，
 * 在回复末尾发一个 source 块声明"这段结论来自哪篇文档"。
 *
 * 数据就是上下文包里的溯源标记（docId + 标题）：检索上线前这个块没有存在意义
 * ——没有检索时做引用等于教模型编出处，这正是它此前被搁置的理由。
 *
 * 刻意极简（title + docId 两个字段）：字段越少模型越抄不错；docId 直接从
 * 【用户上下文】里抄，渲染器负责变成可点的链接。
 */
export const SourceBlockSchema = z.object({
  kind: z.literal("source"),
  id: z.string(),
  title: z.string().max(120).describe("来源文档标题，从【用户上下文】里抄"),
  docId: z.string().max(64).describe("来源文档 id，从【用户上下文】的 docId= 里抄"),
});

export const BlockSchema = z.discriminatedUnion("kind", [
  MarkdownBlockSchema,
  ComponentBlockSchema,
  ChartBlockSchema,
  CanvasBlockSchema,
  TableBlockSchema,
  FormBlockSchema,
  ArtifactBlockSchema,
  Scene3dBlockSchema,
  SourceBlockSchema,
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
export type Scene3dBlockT = z.infer<typeof Scene3dBlockSchema>;
export type Scene3dPayloadT = z.infer<typeof Scene3dPayloadSchema>;
export type Scene3dObjectT = z.infer<typeof Scene3dObjectSchema>;
export type VoxelStructureT = z.infer<typeof VoxelStructureSchema>;
export type Scene3dControlsT = z.infer<typeof Scene3dControlsSchema>;
export type Scene3dPlayerT = z.infer<typeof Scene3dPlayerSchema>;
export type SourceBlockT = z.infer<typeof SourceBlockSchema>;