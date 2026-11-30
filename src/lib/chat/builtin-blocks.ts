import { createElement } from "react";
import type { ReactNode } from "react";
import { z } from "zod";
import type { ZodTypeAny } from "zod";

import { registerBlock } from "@/lib/extensions/registry";
import type { BlockSpec } from "@/lib/extensions/types";
import {
  ArtifactBlockSchema,
  CanvasBlockSchema,
  CanvasPayloadSchema,
  ChartBlockSchema,
  ChartPayloadSchema,
  ComponentBlockSchema,
  DegradedBlockSchema,
  FormPayloadSchema,
  MarkdownBlockSchema,
  MarkdownPayloadSchema,
  Scene3dObjectSchema,
  Scene3dPayloadSchema,
  SourceBlockSchema,
  TablePayloadSchema,
  WhiteboardPayloadSchema,
} from "@/lib/chat/blocks-schema";
import type {
  ArtifactBlockT,
  CanvasBlockT,
  CanvasPayloadT,
  ChartBlockT,
  ChartPayloadT,
  ComponentBlockT,
  DegradedBlockT,
  FormBlockT,
  FormPayloadT,
  MarkdownBlockT,
  Scene3dBlockT,
  Scene3dPayloadT,
  SourceBlockT,
  TableBlockT,
  TablePayloadT,
  WhiteboardBlockT,
  WhiteboardPayloadT,
} from "@/lib/chat/blocks-schema";
import { MarkdownBlock } from "@/components/render/MarkdownBlock";
import { ChartBlock } from "@/components/render/ChartBlock";
import { CanvasBlock } from "@/components/render/CanvasBlock";
import { TableBlock } from "@/components/render/TableBlock";
import { FormBlock } from "@/components/render/FormBlock";
import { ComponentBlock } from "@/components/render/ComponentBlock";
import { ArtifactBlock } from "@/components/render/ArtifactBlock";
import { Scene3dBlock } from "@/components/render/Scene3dBlock";
import { CanvasOpListEditor } from "@/components/render/CanvasOpListEditor";
import {
  ComponentBlockEditor,
  validateComponentDraft,
} from "@/components/render/ComponentBlockEditor";
import { SourceBlock } from "@/components/render/SourceBlock";
import { DegradedBlock } from "@/components/render/DegradedBlock";
import { WhiteboardBlock } from "@/components/render/WhiteboardBlock";

/**
 * 注册内置 Block。
 *
 * 这些 BlockSpec 是块协议与渲染层之间的"胶水"：
 *   - kind 与 BlockSchema.discriminated union 一一对应
 *   - schema 用于解析阶段校验
 *   - render 把 spec 转发给具体渲染器（components/render/*）
 *
 * 用户扩展块的"参考实现"也是这个结构：自己写一个 schema + render，然后调 registerBlock。
 *
 * 备注：render 用 `createElement` 直接调用，而不是 JSX。原因——
 *   在 `return <Type props=... />` 形式下，SWC parser 会把以大写字母开头的标签名
 *   误判为 TypeScript 泛型（<Type<...>>），从而报 "Expected '>', got 'props'"。
 *   用 createElement 完全绕开 JSX 解析，避免歧义。
 */

/**
 * 图形块在页面里的外框：限制到"对话里的阅读宽度"并居中。
 *
 * 为什么需要它：同一个 ChartBlock / CanvasBlock 既在对话气泡里渲染，
 * 也作为工件的一个区块在页面里渲染。对话那一侧宽度天然被限制住
 * （max-w-3xl 的对话列 × 85% 的气泡 − 内边距 ≈ 620px），
 * 而页面那一侧容器是整屏——不限制的话卡片会被拉到一两千像素宽，
 * 观感上"比对话里大一圈、也更扁"，还和旁边的文字块对不齐。
 *
 * 640px 是量出来的折中：比对话气泡略宽一点点，正好等于图表 SVG 的设计宽度
 * （viewBox 640×280），因此放进页面后既不会被拉伸，也不会被压小。
 *
 * 只加在 Registry 的 render 上（页面 / 预览 / 分享页），对话流走的是
 * BlockScheduler 直连渲染器，不受影响、保持原样。
 *
 * 纵向只留 py-2（8px）：图表卡片自己还有 my-3（12px），合起来 20px，
 * 跟它在对话里占的高度一致。给多了会把转出来的工件撑得很散。
 */
const FIGURE_FRAME = "mx-auto w-full max-w-[40rem] px-4 py-2";

/** 给图形块套一层外框，保持对话里的观感。 */
function figure(chart: ReactNode): ReactNode {
  return createElement("div", { className: FIGURE_FRAME }, chart);
}

export function registerBuiltinBlocks(): void {
  // 1. markdown：默认块，未被任何 fence 包裹的文本都归这里。
  // 泛型用"内容层"类型（去掉协议字段 kind / id）：schema、example、检视器表单
  // 三者因此完全一致，都只面对真正的内容字段。
  const markdownSpec: BlockSpec<Omit<MarkdownBlockT, "kind" | "id">> = {
    kind: "markdown",
    label: "Markdown",
    description: "默认块：未用 ```fence``` 包裹的文本都渲染为 Markdown。",
    category: "content",
    // 用内容层 schema（只有 source）：对话里就地编辑这个块时，
    // 表单里不会冒出 kind / id 两个不该由用户改的字段。
    schema: MarkdownPayloadSchema as unknown as ZodTypeAny,
    // example 供提示词与 validateBlockExamples 用：块示例全部出自 Registry，
    // 不再手写，改了 schema 也不会教模型错的形状。
    example: {
      source: "结论：**先用表格对齐口径**，再谈自动化。\n\n- 第一步：拉齐字段\n- 第二步：定责任人",
    },
    render: ({ payload }) => {
      const p = payload as MarkdownBlockT;
      return createElement(MarkdownBlock, { source: p.source });
    },
  };
  registerBlock(markdownSpec);

  // 2. chart：自写 SVG 4 类图表。
  //
  // category 刻意标成 layout：图表既是"对话里的渲染壳"，也是"可插入页面的积木"——
  // 对话里生成的图表块要能原样变成工件的一个区块，进而在检视器里改、在区块库里加。
  // schema 用 ChartPayloadSchema（不含 kind / id），这样检视器派生出的表单
  // 只有真正的内容字段。
  const chartSpec: BlockSpec<ChartPayloadT> = {
    kind: "chart",
    label: "图表",
    description:
      "数据图表：折线 / 柱状 / 饼图 / 雷达。有数值对比或趋势时用它，配一段文字说明更好。",
    category: "layout",
    schema: ChartPayloadSchema as unknown as ZodTypeAny,
    example: {
      chartType: "bar",
      title: "季度营收",
      data: [
        { 季度: "Q1", 营收: 120 },
        { 季度: "Q2", 营收: 180 },
      ],
      xKey: "季度",
      yKeys: ["营收"],
    },
    render: ({ payload }) => {
      const p = payload as ChartBlockT;
      return figure(createElement(ChartBlock, { block: p }));
    },
  };
  registerBlock(chartSpec);

  // 3. canvas：自绘 SVG 指令（rect / circle / line / text / arrow）。
  const canvasSpec: BlockSpec<CanvasPayloadT> = {
    kind: "canvas",
    label: "画布",
    description: "自绘示意图：流程、结构、关系图。ops 支持 rect / circle / line / text / arrow。",
    category: "layout",
    schema: CanvasPayloadSchema as unknown as ZodTypeAny,
    // 可编辑面（docs/块编辑方案.md §3）：ops 数组走自定义编辑器——图元列表
    // （类型 + 摘要）点选展开正交字段，与画布点选双向联动（P2）；自动表单
    // 表达不了这种跨条目重组，坐标字段按 §7 不出现在表单里。
    edit: CanvasOpListEditor,
    editHint:
      "调整布局或增删图元？用「追问」让 AI 重画——坐标是整体算出来的，人手改一处箭头不会跟。",
    example: {
      width: 640,
      height: 360,
      ops: [
        { op: "rect", x: 40, y: 40, w: 200, h: 80, fill: "var(--canvas-node)" },
        { op: "text", x: 60, y: 85, text: "开始", size: 14, fill: "var(--chart-1)" },
      ],
    },
    render: ({ payload }) => {
      const p = payload as CanvasBlockT;
      return figure(createElement(CanvasBlock, { block: p }));
    },
  };
  registerBlock(canvasSpec);

  // 4. table：明细数据表。
  //
  // category 同 chart 标成 layout：一张对比表放进页面是有意义的（参数表 / 价格表），
  // 对话里的表格也要能原样变成工件的一个区块。
  const tableSpec: BlockSpec<TablePayloadT> = {
    kind: "table",
    label: "表格",
    description:
      "明细数据表：多字段、多行对比。字段超过 3 个或需要逐行查看时用表格而不是图表——图表看趋势，表格看明细。",
    category: "layout",
    schema: TablePayloadSchema as unknown as ZodTypeAny,
    example: {
      title: "方案对比",
      columns: ["方案", "成本", "上线周期"],
      data: [
        { 方案: "自建", 成本: "高", 上线周期: "3 个月" },
        { 方案: "采购", 成本: "中", 上线周期: "2 周" },
      ],
    },
    render: ({ payload }) => {
      const p = payload as TableBlockT;
      return figure(createElement(TableBlock, { block: p }));
    },
  };
  registerBlock(tableSpec);

  // 5. form：让 AI 递上一组选项，把"要用户补的信息"变成界面。
  //
  // category 刻意**不是** layout：表单的接收方是对话，而发布出去的页面没有对话。
  // 不进 layout 就意味着它不会出现在区块库和"页面积木"提示词里——
  // 模型也就不会往静态页面里塞一个填不了的表单。
  const formSpec: BlockSpec<FormPayloadT> = {
    kind: "form",
    label: "表单",
    description:
      "收集结构化输入：需要用户提供选项 / 数字 / 简短说明时用。提交后作为一条消息发进对话。",
    category: "custom",
    schema: FormPayloadSchema as unknown as ZodTypeAny,
    example: {
      title: "先确认几件事",
      fields: [
        { key: "budget", label: "预算", type: "choice", options: ["10 万以内", "10-50 万", "50 万以上"] },
        { key: "team", label: "团队规模", type: "number", placeholder: "人数" },
      ],
      submitLabel: "确认",
    },
    render: ({ payload }) => {
      const p = payload as FormBlockT;
      return figure(createElement(FormBlock, { block: p }));
    },
  };
  registerBlock(formSpec);

  // 6. component：白名单 React 组件，按 blockKind 二次查 Registry。
  //
  // 编辑（docs/块编辑方案.md §3 委托编辑）：自己的两个协议字段都不以原始
  // 形态给用户改——blockKind 只读（改了等于换组件），props 委托给目标块的
  // editSchema 渲染；保存闸门经 editValidate 用目标块全量 schema 校验 props
  //（产出 schema 的 props 是 z.record(z.any())，拦不住写坏内层的值）。
  const componentSpec: BlockSpec<Omit<ComponentBlockT, "kind" | "id">> = {
    kind: "component",
    label: "组件",
    description: "白名单 React 组件；blockKind 引用另一个 BlockSpec。",
    category: "content",
    // 与其他块一致：schema 用"内容层"（去掉 kind / id），这样检视器与示例
    // 都只面对真正的内容字段。
    schema: ComponentBlockSchema.omit({
      kind: true,
      id: true,
    }) as unknown as ZodTypeAny,
    edit: ComponentBlockEditor,
    editValidate: validateComponentDraft,
    example: {
      blockKind: "pricing-card",
      props: {
        title: "订阅方案",
        plans: [
          { name: "个人版", price: "¥0 / 月", features: ["5 个会话"] },
          { name: "专业版", price: "¥39 / 月", features: ["无限会话"], highlight: true },
        ],
      },
    },
    render: ({ payload }) => {
      const p = payload as ComponentBlockT;
      return createElement(ComponentBlock, { block: p });
    },
  };
  registerBlock(componentSpec);

  // 5. artifact：与 component 同源，语义代表"完整落地页片段"。
  const artifactSpec: BlockSpec<Omit<ArtifactBlockT, "kind" | "id">> = {
    kind: "artifact",
    label: "工件",
    description: "落地页片段：hero / pricing / features 等可单独精修。",
    category: "layout",
    schema: ArtifactBlockSchema.omit({
      kind: true,
      id: true,
    }) as unknown as ZodTypeAny,
    example: {
      blockKind: "page",
      payload: {
        description: "产品落地页：Hero + 特性 + 收尾",
        blocks: [
          {
            kind: "hero",
            props: {
              eyebrow: "新产品发布",
              title: "把对话编织成任意界面",
              subtitle: "描述你想要的页面，Loom 把它拆成可编辑的区块。",
              primaryCta: "免费开始",
              secondaryCta: "看示例",
              align: "center",
            },
          },
          {
            kind: "cta",
            props: {
              title: "现在就开始",
              subtitle: "三步得到属于你的产品页：描述、精修、发布。",
              buttonLabel: "进入对话",
              buttonHref: "#",
            },
          },
        ],
      },
    },
    render: ({ payload }) => {
      const p = payload as ArtifactBlockT;
      return createElement(ArtifactBlock, { block: p });
    },
  };
  registerBlock(artifactSpec);

  // 8. scene3d：声明式三维场景（three 在 Scene3dBlock 内部走 dynamic 边界，
  //    本 spec 与调度壳只有几百字节，不进首包代价）。
  //    category 同 chart 标 layout：可随块转工件、将来进文档插入菜单。
  //    description 写"什么时候用"并点明"不写代码"——它是提示词的一部分。
  const scene3dSpec: BlockSpec<Scene3dPayloadT> = {
    kind: "scene3d",
    label: "三维场景",
    description:
      "可旋转缩放的 3D 场景：需要展示立体结构、几何关系、空间布局、分子或机械结构时用它。objects 用有限几何体原语（box/sphere/cylinder/cone/torus/knot/plane）加位置、颜色、动画组合声明；大量同质方块组成的宏观结构（建筑、像素图、晶格）用 voxelStructures 的分层字符画表达。用户想要**可玩的小游戏**（走动、操控角色、闯关）时在 payload 里给 controls（输入/相机/速度）+ player（角色声明），objects 里 solid:true 的几何体是玩家碰不到的障碍。用户要**多个房间互相连通**（推开这扇门走到另一间房）时，一个块只画一间房，用 world + room + doors 把多个块连成一个世界——不要在一个块里画两间房。不要写代码或引用外部模型。",
    category: "layout",
    schema: Scene3dPayloadSchema as unknown as ZodTypeAny,
    // 可编辑面（docs/块编辑方案.md §3）：只暴露正交字段——对象的名字/颜色/
    // 缩放/透明度/线框 + 场景说明。position/rotation/params/animation/
    // controls/map/doors 全不进表单：几何与引擎参数是耦合的，走追问。
    // 用 pick 从产出 schema 挑字段——编辑面永远不与产出面漂移。
    editSchema: z
      .object({
        caption: z.string().optional(),
        objects: z
          .array(
            Scene3dObjectSchema.pick({
              name: true,
              color: true,
              scale: true,
              opacity: true,
              wireframe: true,
            }),
          )
          .max(64)
          .optional(),
      })
      .describe("三维场景的可编辑面：正交字段 only") as unknown as ZodTypeAny,
    editHint:
      "改位置、加物体、调动画/相机是结构修改——用块工具条的「追问」让 AI 调整。",
    example: {
      caption: "太阳系俯视：地球绕太阳公转，底座是体素观星台（可拖拽旋转视角）",
      camera: { position: [0, 6, 9], target: [0, 0, 0] },
      objects: [
        { name: "太阳", geometry: "sphere", params: { radius: 1.4 }, color: "brand" },
        {
          name: "公转轨道",
          geometry: "torus",
          params: { radius: 3.5, tube: 0.03 },
          rotation: [1.5708, 0, 0],
          color: "neutral-300",
        },
        {
          name: "地球",
          geometry: "sphere",
          params: { radius: 0.45 },
          position: [3.5, 0, 0],
          color: "neutral-500",
          animation: "orbit",
        },
      ],
      // 体素 few-shot：两层的观星台底座。few-shot 的职责是教会"字符画 + 图例"
      // 这个格式本身，所以刻意小（约 15 行）；坐标由字符位置自动算出，
      // 不写任何 position——这正是体素表示法的卖点。
      voxelStructures: [
        {
          name: "观星台",
          origin: [-2.4, -1.8, -2.4],
          cellSize: 0.8,
          legend: { s: "neutral-600", d: "neutral-400" },
          names: { s: "台基", d: "台阶" },
          layers: [
            "ssssss\nssssss\nssssss\nssssss\nssssss\nssssss",
            "dddddd\ndssssd\ndssssd\ndssssd\ndssssd\ndddddd",
          ],
        },
      ],
    },
    render: ({ payload }) => {
      const p = payload as Scene3dBlockT;
      return figure(createElement(Scene3dBlock, { block: p }));
    },
  };
  registerBlock(scene3dSpec);

  // 9. source：引用来源（P2 §5.3）。
  //    category 刻意不是 layout：它是"回答可信度"的元信息，不是页面内容，
  //    转成工件/插进页面都没有意义。example 会被提示词引用（教模型怎么写），
  //    所以标题与 docId 的形状必须与上下文包里的溯源标记一致。
  const sourceSpec: BlockSpec<Omit<SourceBlockT, "kind" | "id">> = {
    kind: "source",
    label: "引用来源",
    description:
      "回答引用了用户的历史文档时，在回复末尾用它声明来源（标题 + docId，从【用户上下文】里抄）。没有【用户上下文】时不要发这个块。来源标了「编译知识」（主题页/索引页）时 level 填 wiki，其余填 raw。",
    category: "custom",
    schema: SourceBlockSchema.omit({ kind: true, id: true }) as unknown as ZodTypeAny,
    example: {
      title: "Q3 产品规划",
      docId: "doc_x7k2m9",
    },
    render: ({ payload }) => {
      const p = payload as SourceBlockT;
      return createElement(SourceBlock, { block: p });
    },
  };
  registerBlock(sourceSpec);

  // 10. degraded：解析器内部产物（围栏解析失败的降级卡）。
  //     internal: true —— 模型不产出这种围栏（也不在 parser 的 SUPPORTED_KINDS 里），
  //     没有也不该有 example。注册它的理由只有渲染分发的一致性：文档页 / 分享页
  //     都按 kind 查 Registry 渲染，未注册会退化成"渲染器已不可用"的裸 pre。
  const degradedSpec: BlockSpec<Omit<DegradedBlockT, "kind" | "id">> = {
    kind: "degraded",
    label: "降级提示",
    description: "围栏解析失败时解析器产出的提示卡（原因 + 原文），模型不直接使用。",
    category: "custom",
    internal: true,
    schema: DegradedBlockSchema.omit({ kind: true, id: true }) as unknown as ZodTypeAny,
    render: ({ payload }) => {
      const p = payload as DegradedBlockT;
      return createElement(DegradedBlock, { block: p });
    },
  };
  registerBlock(degradedSpec);

  // 11. whiteboard：自由绘图白板（docs/画板方案.md）。
  //     category 标 layout（方案 §4.1）：画板块可被工件整页提案携带；
  //     专用围栏清单（block-catalog 的 DEDICATED_FENCE_KINDS）已收录，
  //     不会错教成 component 写法。
  //     没有自定义 edit：绘画本身就是编辑，检视器表单对 elements JSON 无意义；
  //     example 是空白板——AI 通常只产"一块空画板 + 一句邀请语"（方案 §4.1）。
  const whiteboardSpec: BlockSpec<WhiteboardPayloadT> = {
    kind: "whiteboard",
    label: "白板",
    description:
      "自由绘图白板：用户可在上面手绘草图，画完点「发给 AI」把图片发回对话。想请用户把想法画出来时递一块空白板，用 invitation 写一句邀请。",
    category: "layout",
    schema: WhiteboardPayloadSchema as unknown as ZodTypeAny,
    example: {
      elements: "[]",
      invitation: "把你脑子里的流程随手画出来吧，画完点「发给 AI」我来帮你分析。",
    },
    render: ({ payload }) => {
      const p = payload as WhiteboardBlockT;
      return createElement(WhiteboardBlock, { block: p });
    },
  };
  registerBlock(whiteboardSpec);
}