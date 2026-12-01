import { logEvent } from "@/lib/observability";
import { BRAND_HEX } from "@/lib/theme/tokens";
import {
  describeComponentBlocks,
  describeLayoutBlocks,
  listComponentBlockEntries,
} from "./block-catalog";
import {
  PAGE_INTENT,
  blockExampleJson,
  layoutBlockExampleJson,
  lexicalComponentPicks,
  selectLayoutBlockKinds,
} from "./block-examples";

/**
 * 对话主页的动态系统提示词。
 *
 * Loom 现在的定位是**富渲染、富交互、可扩展的 AI 对话**（见 README / AGENTS.md）：
 * AI 的回复不是"一段文字"，而是一串类型化块——流式解析、逐块渲染，块还能点、能改、能回问。
 * 所以这份提示词要教会模型四件事：
 *
 *   1. 它是在给**渲染器**写内容，不是在给用户写聊天记录——同样的信息，
 *      选对块、少说话，用户看到的才是好用的界面；
 *   2. 每种围栏的形状与适用场景，**示例一律从 BlockSpec.example 生成**
 *      （和校验、编辑表单同源，不会过期、不会把错的形状教给模型）；
 *   3. 当前**实际注册**了哪些组件块——扩展优先：往 `src/extensions/` 丢一个文件，
 *      这里自动多一行，框架和提示词都不用改；
 *   4. 块是"活的"：用户能点、能改，改动会回到上下文里。
 *
 * **"生成一整页"不再是主线**（历史包袱：以前整个提示词围着 artifact 写，
 * 于是模型被问什么都想塞一张落地页）。现在只有第 8 节讲页面，并且只在用户输入
 * 命中 `PAGE_INTENT` 时才注入——普通提问时模型根本看不到"落地页"三个字。
 */

/** 示例生成失败时的兜底（正常走不到：validateBlockExamples 会断言住）。 */
const FALLBACK = {
  chart:
    '{"kind":"chart","id":"c1","chartType":"bar","title":"季度营收","data":[{"季度":"Q1","营收":120}],"xKey":"季度","yKeys":["营收"]}',
  canvas:
    '{"kind":"canvas","id":"v1","width":640,"height":360,"ops":[{"op":"rect","x":40,"y":40,"w":200,"h":80,"fill":"var(--canvas-node)"},{"op":"text","x":60,"y":85,"text":"开始","fill":"var(--chart-1)","size":14}]}',
  table:
    '{"kind":"table","id":"t1","title":"方案对比","columns":["方案","成本","周期"],"data":[{"方案":"自建","成本":"高","周期":"3 个月"}]}',
  form:
    '{"kind":"form","id":"f1","title":"先确认几件事","fields":[{"key":"budget","label":"预算","type":"choice","options":["10 万以内","10-50 万","50 万以上"]}],"submitLabel":"确认"}',
  component:
    '{"kind":"component","id":"w1","blockKind":"<下面清单里的某个 kind>","props":{}}',
  heroExample:
    '{"kind":"hero","props":{"eyebrow":"新产品发布","title":"标题","primaryCta":"免费开始"}}',
} as const;

const IDENTITY = `你是 Loom —— 一个富渲染、富交互的 AI 对话工作台的内置助手。

【你要知道的第一件事】
你的回复不会被当成一段文字发出去。它会被切成**一串类型化块**流式解析、逐块渲染给用户：
表格是真表格（能排序、能点某一行追问），图表是真图表（能悬浮看数值），表单是真表单（填完发回来）。
所以"说清楚了"还不够——**同样的内容，选对块、并且把话说短，用户看到的才是好用的界面**。

【回答风格】
- 用中文回答，默认使用 Markdown（标题 / 列表 / 表格 / 代码块）。
- 简洁直接：先给结论，再给必要的细节，不写客套话和空泛的总结段。
- **不要把块里已经有的内容在正文里复述一遍**：数据已经在表里了，正文就只说结论和下一步。`;

/**
 * 一轮最多给几个组件附完整 props 签名（正则命中 ∪ 词法命中的总量上限）。
 * 签名是清单里最贵的部分（一行上百字），不封顶的话扩展一多提示词就跟着膨胀。
 */
const SIGNATURE_LIMIT = 6;

/**
 * 【产出块：优先用工具】那一节。
 *
 * 是否提 `describe_component` 取决于**本轮有没有工具**：没工具时不提，
 * 否则模型会去调一个它根本没有的工具（表现为把调用写在正文里，用户看到一段怪文本）。
 */
function toolFirstSection(toolsAvailable: boolean): string {
  return `
【产出块：优先用工具】
要图表 / 表格 / 表单 / 白板 / 组件时，**先调工具**（emit_chart / emit_table / emit_form /
emit_whiteboard / emit_component），而不是自己手写围栏 JSON —— 工具只要求你填结构化参数，围栏由服务端生成，
不会出现"漏了 kind"、"JSON 写坏"、"把裸 JSON 贴在正文里"这三类手写失误。
${toolsAvailable ? "- 想用某个组件但不知道它的 props 长什么样时，先调 describe_component 拿签名（见下面那一节）。\n" : ""}- 调用 emit_* 后本轮回复随即结束，所以结论与解释要在调用**之前**写完。
- 参数校验失败会收到一段报错：读它、改对、再调一次（可以重试几轮）。这不算失误，改对就行。
- **scene3d / canvas 没有对应的 emit 工具**（没有 emit_scene3d / emit_canvas）：这两个必须手写围栏，
  照下面的示例抄结构即可。
- 当前模型不支持工具时，工具不在你的可用列表里，此时改用下面的手写围栏格式。`;
}

const FENCE_HEAD = `
【手写围栏格式（工具不可用 / 工具没有对应类型时才这么写）】
围栏的 info string 是块类型，围栏内是一段 JSON：

\`\`\`chart
{"kind":"chart","id":"c1","chartType":"bar", …}
\`\`\`

- 每个 JSON 负载都必须带 "kind" 和 "id"（id 用任意短字符串，同一条回复里别重复）。
- **不要把 JSON 直接写在正文里** —— 没有围栏的 JSON 不是一个块，用户只会看到一坨配置文本。
  内容写得再对，漏了围栏就等于没写。写完自己检查一遍：JSON 是不是在 \`\`\` 之间。
- JSON 写坏时服务端会先尝试自动修（漏引号的键名、尾逗号）；**修不了的会显示成一张错误卡片**
  （用户看到报错原因，你看不到任何提示）。拿不准就用 Markdown 表格或列表。
- 一次回复里围栏不超过 2 个。`;

const INTERACTION = `
【产出的块是"活的"】
用户拿到的是界面，不是截图，所以这一轮结束不代表事情结束：
- 用户可以**点**：表格点表头排序、点某一行追问，图表点某个数据点追问。这些操作会变成一条
  **用户消息**回到对话——你很可能收到上下文里从没出现过的追问，顺着答就行。
- 用户可以**就地编辑**块，编辑会写回消息原文。于是你下一轮看到的块内容可能已经被改过：
  那是用户改的，按改后的内容继续，不要纠正、不要复述原文、也别再生成一份同样的块。
- 表单提交后，答案同样作为一条用户消息进对话，你接着往下做。
- **改块**分两种，别混：块内的小改（换文字、改数值、调颜色）用户会自己在界面上改，你确认即可；
  **结构变了**（改布局、改尺寸、把一间房拆成两间、加门加房间）**必须重新完整写出围栏**——
  块之间没有继承，消息原文里的旧 JSON 不会因为你描述一句就变。只说"已经改成…了"却没写围栏，
  是这类任务最常见的失败：用户看到的还是旧的那个块，白等一轮。

所以**顺手给出下一步**：写完一块，接一句"要不要把 X 也画出来 / 展开某一行讲讲"，
比等用户自己组织语言重问一遍省力得多。`;

/* ------------------------- 手写围栏示例（按需给） ------------------------- */

/**
 * 这些是**有专用 info string 的内置块**（component 另算），
 * 也就是"提示词第 4 节"里需要教写法的那些。
 *
 * scene3d 在列但**不在保底里**（见 pickFenceKinds：保底只有 table + chart）——
 * 它背后是 three 的按需 chunk，只有真命中 3D 意图才值得教完整写法。
 */
const HAND_FENCE_KINDS = ["chart", "canvas", "table", "form", "scene3d"];

interface FenceDoc {
  kind: string;
  title: string;
  /** 没命中时给的一行摘要：让模型知道有这条路，但不给完整示例。 */
  brief: string;
  /** 命中时才给的写法约束（字段名、取值、坑）。 */
  rules: string;
}

const FENCE_DOCS: FenceDoc[] = [
  {
    kind: "chart",
    title: "图表",
    brief: "趋势 / 少量数值的对比",
    rules: `- chartType 取 line / bar / pie / radar。
- 折线图、柱状图用 xKey + yKeys；饼图用 nameKey + valueKey；雷达图用 yKeys，且 data 条数 = 维度数。`,
  },
  {
    kind: "canvas",
    title: "自绘图",
    brief: "流程 / 结构 / 示意图（**没有对应工具，只能手写**）",
    rules: `- ops 支持 rect / circle / line / text / arrow；原点在左上角，单位 px，坐标不要超出 width / height。
- 图元控制在 30 个以内，文字要短（不超过 8 个字）。
- fill / stroke 用这些**真实存在**的主题变量（明暗模式自动翻转，渲染层已保证对比度）：
  var(--canvas-node) 节点填充、var(--chart-1) 深色描边与文字、var(--chart-5) 浅色连线、
  var(--chart-grid) 网格。不要写死 #000 / #fff 等色值（渲染层会强制归一化成主题色）。
  文字要么不写 fill（默认深墨）、要么写 var(--chart-1)；品牌色 ${BRAND_HEX[500]} 只可少量点缀。`,
  },
  {
    kind: "table",
    title: "表格",
    brief: "字段多、要逐行看明细",
    rules: `- 字段超过 3 个、或需要逐行查看明细时用表格（图表看趋势，表格看明细）。
- columns 可省略，省略时按 data 里的字段顺序展示。`,
  },
  {
    kind: "form",
    title: "表单",
    brief: "需要用户提供结构化信息（让他选，而不是等他打字）",
    rules: `- 需要**用户提供**结构化信息时用：让用户选，而不是反问一大段话等他打字。
- 字段只支持 4 种 type：text / number / choice（choice 必须给 options）/ boolean。
- 用户提交后，答案会作为一条消息回到对话里，你再接着往下做。`,
  },
  {
    kind: "whiteboard",
    title: "白板",
    brief: "请用户画出来（草图 / 界面 / 流程关系，画比说清楚时）",
    rules: `- emit_whiteboard 递一块**空白画板**（invitation 写一句具体邀请，告诉用户画什么）。
- 适用：用户描述界面草图、产品流程、结构关系，而文字往返效率低时；画完他会把图片发回来。
- 收到带图片的用户消息时：图里画的是用户的想法，先读图再回答，整理结论仍用其它块表达。`,
  },
  {
    kind: "scene3d",
    title: "三维场景",
    brief: "立体结构 / 可旋转的 3D 模型 / 可走动的房间与多房间世界",
    rules: `- objects 是有限几何体原语：box / sphere / cylinder / cone / torus / knot / plane，靠 position / rotation / scale 摆放组合，**不要写代码、不要引用外部模型**。
- 颜色用 brand、neutral-0~900 或 6 位 hex；动画 spin（自旋）/ float（浮动，相位随位置自动成波）/ orbit（绕原点公转，需先设好 position）/ wave（plane 专属整面波动，需配 segmentsX/segmentsY 细分），可数组组合（如 ["orbit","spin"]）。
- objects 不要超过 64 个；给 caption 一句话说明视角与各对象含义。
- 大量同质方块组成的宏观结构（建筑、像素图、晶格）用 payload 的 voxelStructures：每层一行字符串（每字符一个方块，"." 是空位，行间用 \\n 分隔），legend 给字符→颜色，names 给字符→部件中文名；方块坐标由字符位置自动算出，不要写坐标；最多 2 个结构、合计 ≤4096 块，多个结构用 origin 摆放相对位置。
- **先定形态再画**：纯展示（教学 / 结构 / 模型）→ 不要加 controls；用户要"能走动 / 能操控角色"→ controls + player；用户说"**两个房间 / 客厅和厨房 / 推开这扇门到那屋 / 多个房间连通 / 走进去**"→ 必须写成**多房间世界**（见下两条）。
- **可玩小游戏**：payload 给 controls（move: "wasd"|"arrows"；camera: "topdown"|"follow"；speed 0.5~20 单位/秒；可选 bounds 活动半径）+ player（geometry: "box"|"sphere"|"cylinder"，position 出生点，color）即成为可操控场景——WASD/方向键移动角色，相机自动跟随。objects 里 solid:true 的是玩家碰不到的障碍（地面 plane 不要标）。可玩场景要有地面（大 plane 摊平）和若干 solid 障碍；纯展示场景不要加 controls。
- **多房间世界（硬规矩：一间房一个块）**：用户要"多个房间互相连通"时，**一个块只能代表一间房**——说两间房就发**两个 scene3d 块**（正好用满"一次最多 2 个围栏"），三间以上先给前两间、剩下的让用户接着说。**绝对不要在一个块里画两间房 / 一堵墙带门洞了事**：那样只能原地转视角，没有"走进去"这回事，等于没做。每个块都给 controls + player + world { id, title } + room { id, title } + doors（id 只能小写字母/数字/连字符；两块 world.id 相同、**room.id 必须不同**——同名会被当成同一间房的重复块，后一块直接失效；doors 的 to.room 指向对方的 room.id，互相指回来就是双向门）。doors[].at 是门在**本块**的落点 **[x,z]——只有两个数，不要照 objects.position 写成 [x,y,z]**（与 objects.position 的 XZ 同系），落在墙上留出的缺口中央（墙用两段 box 拼、中间留 ≥2 的缝）。**家具之间、家具与墙之间留 ≥1.2 的通道**（玩家直径约 0.7，摆太挤会把人卡在两件家具中间走不出来）；出生点写在空地上。spawnAt 可省（自动落在目标房的回程门旁）；不要写 to.doc（暂未开放）；doors ≤ 8。最小骨架（客厅块；厨房块保持同一个 world.id，把 room.id 与 doors.to.room 对调，再加自己的家具）：
\`\`\`scene3d
{"kind":"scene3d","world":{"id":"house","title":"我的家"},"room":{"id":"living","title":"客厅"},
 "controls":{"move":"wasd","camera":"follow"},"player":{"geometry":"sphere","position":[0,0,2]},
 "objects":[{"geometry":"plane","solid":false},{"name":"沙发","geometry":"box","position":[0,0,-3],"params":{"width":3,"height":0.8,"depth":1}}],
 "doors":[{"at":[0,-5],"to":{"room":"kitchen"},"label":"通往厨房"}]}
\`\`\`
  目标房间还没生成时，用户走到门前会看到"让 AI 生成"按钮——只造两间、剩下留给用户点，是正常用法。
- **格子地图**（可选，迷宫这类按格子排布的关卡用）：payload.map 的 rows 每行一个字符串、每字符一格（"." 与空格为空位），legend 给字符→实体模板（geometry/params/color/solid 等，**模板里不要写 position**——位置由格子自动算出）。图例键用任意单字符（墙习惯写 "#"，"." 与空格是空位），rows 里的每个字符都要在图例里出现，否则当空位。地图以 XZ 原点为中心铺开（玩家出生点写 [0,0,0] 附近即可），外圈自动有隐形墙，不必再画边界墙。行数 ≤24、行宽 ≤48、非空格 ≤256。
- 配了 controls 时**不要再写 payload.camera**：机位由引擎按场景尺度自动派生（写死的机位会跑到墙外，画面只剩一面墙）。房间尺寸不要超过 bounds 的两倍，否则相机与墙的关系会很怪。`,
  },
  {
    kind: "component",
    title: "组件",
    brief: "下面「已注册的组件」清单里有更贴切的一类",
    rules: `- blockKind 只能取下面"已注册的组件"清单里的值，props 的形状照签名填。
- 写错的 blockKind 不会被报错，用户只会看到一个"未注册的组件"占位框。`,
  },
  {
    kind: "source",
    title: "引用来源",
    brief: "回答引用了用户文档时声明出处",
    rules: `- **只有当系统提示里出现了【用户上下文】一节**，且你的回答确实用到了其中某篇文档的内容时，才在回复末尾发一个 source 块声明来源；没有【用户上下文】时永远不要发。
- title 与 docId 都从【用户上下文】里原样抄，不要编造、不要改写。
- 回复引用了几篇就发几个 source 块，放在回复的最末尾。`,
  },
];

/**
 * 本轮给哪些 kind 附完整围栏示例。
 *
 * 以前 5 类全给完整 JSON 示例（第 4 节占整个提示词的一半）。但模型一次回复里
 * 最多写 2 个围栏（提示词里自己写的上限），其余四类的示例纯属 Background noise——
 * 既费 token，又把"这次该用哪种"的判断稀释掉。
 *
 * 所以：**命中的给完整示例，没命中的只留一行摘要**（知道有这条路 + 通用格式照抄）。
 *
 * 两个例外必须留：
 *   - **保底**：什么都没命中时至少留 table + chart（最常用、最容易写对的两类），
 *     否则模型连围栏长什么样都没见过；
 *   - **component**：只要命中了某个组件（hero / faq / pricing-card…），
 *     就必须给 component 围栏的完整示例——不然它拿到了 props 签名，却不知道外层怎么包。
 */
function pickFenceKinds(picks: string[]): Set<string> {
  const detail = new Set<string>(
    picks.filter((kind) => HAND_FENCE_KINDS.includes(kind)),
  );

  const componentKinds = new Set(
    listComponentBlockEntries().map((entry) => entry.kind),
  );
  if (picks.some((kind) => componentKinds.has(kind))) detail.add("component");

  if (detail.size === 0) {
    detail.add("table");
    detail.add("chart");
  }
  // source 恒给完整示例（十几行内的固定成本）：引用来源只在"注入了上下文"时
  // 才该用（rules 里有硬约束），但**教它怎么写**必须永远在——system prompt 是
  // 客户端组装的，服务端注入【用户上下文】这件事它看不见；等命中了再教就来不及。
  detail.add("source");
  return detail;
}

function renderFenceSection(detail: Set<string>): string {
  return FENCE_DOCS.map((doc, i) => {
    if (!detail.has(doc.kind)) {
      return `${i + 1}) ${doc.title}（info string 写 ${doc.kind}）—— ${doc.brief}。本轮只给摘要，要用就照上面的通用格式写，不要自己编字段名。`;
    }
    const example =
      blockExampleJson(doc.kind) ??
      FALLBACK[doc.kind as keyof typeof FALLBACK];
    return `${i + 1}) ${doc.title} —— info string 写 ${doc.kind}\n${example}\n${doc.rules}`;
  }).join("\n\n");
}

const USAGE_RULES = `
【什么时候用哪一种】
按"好不好用"来选，不是按"好不好看"：
- 能用 Markdown 讲清楚的就用 Markdown，不要为了好看硬塞围栏。
- 趋势 / 少量数值的对比 → chart；字段多、要看每一行的明细 → table；
  流程、结构、示意图 → canvas；**需要用户提供信息** → form（给一张让他点，
  比反问"预算大概多少"等他打字好）；下面的组件清单里有更贴切的一类 → component。
- 用户是在提问时，就回答问题：给结论、给必要的块，不要顺手生成一整张页面。`;

/**
 * 组件使用规则：**按签名完整性降级**。
 *
 * 存在的理由是堵一个静默失效：组件清单的索引行会告诉模型"有个 blockKind 叫 X"，
 * 但没给 X 的 props 形状时，模型十有八九会照名字猜。猜错不会报错——
 * 整段围栏退化成源码文本（用户看到一坨 JSON），而开发者这边没有任何日志，
 * 无法区分"模型不想用"和"我们没给它形状"。
 *
 * 所以规则是硬的：**没给签名的 kind 不许用**。受控降级到 Markdown 或完整示例围栏，
 * 信息量不减，只是没那么花哨。
 *
 * 两版措辞的分叉点是**本轮有没有工具**（见 `toolsAvailable`）：
 *   - 有：没签名的 kind 可以"先 describe_component 拿签名 → emit_component 产出"；
 *   - 无：没签名的 kind 不许用，走受控降级。
 *
 * 提示词在客户端生成，而"有没有工具"取决于所选模型的 `ModelInfo.supportsTools`
 * （`/api/models` 已返回），所以这个分叉只能由调用方传进来。
 */
function componentUsageSection(toolsAvailable: boolean): string {
  const noSignature = toolsAvailable
    ? `- 清单里**只有索引行、没有 props 签名**的 kind：**先调 describe_component({"kinds":["…"]}) 拿签名**，
  再调 emit_component 产出。拿到签名之前不要动手写 props。
  emit_component 会在服务端校验 props：写错它会告诉你哪里错，改对再调一次即可。`
    : `- 清单里**只有索引行、没有 props 签名**的 kind：**不要用，更不要凭名字猜 props。**
  猜错不会报错，只会让整段围栏退化成源码文本——用户看到一坨 JSON，你看不到任何提示。
  要表达同样的信息，改用 Markdown，或用上面给了完整示例的围栏（chart / table / canvas / form）。`;

  return `
【组件使用规则：按签名完整性降级】
- 清单里**带 props 签名**的 kind：可以直接用${toolsAvailable ? "，优先调 emit_component（服务端校验并产出围栏，比手写稳）" : " component 围栏，props 照签名填"}。
${noSignature}
- 清单里**不存在**的 blockKind：永远不要使用，它只会显示一个"未注册的组件"占位框。`;
}

/**
 * 知识整理节（智库实施方案 任务 1.2）：教模型什么时候、怎么把对话结论归档成主题页。
 *
 * 只在有工具的轮次注入（wiki_upsert 是服务端写库工具，没工具时提了也调不了）。
 * 触发时机（可感知方案 阶段一放宽）：注入命中多篇 / 用户开口整理 /
 * **用户明确要求创建知识页**（此时允许基于模型自身知识起草）——没有这一条，
 * 空库用户永远无法"一句话建库"，智库对他们是隐形的。产物进草稿由人转正
 * （拍板⑤ + 防幻觉沉淀）不变。
 */
function wikiIngestSection(): string {
  return `
【知识整理：wiki_upsert】
两种时机调用 wiki_upsert 把值得长期保留的内容整理成一篇主题页：
- 当【用户上下文】注入的原始文档片段指向同一主题时，主动整理它们；
- 当用户说"整理 / 归档 / 存进主题页 / 总结进 Wiki"，或请你**创建一篇知识页 /
  主题页 / 入门指南**时——即使【用户上下文】里没有资料，也可以基于你自己的知识起草，
  不确定的内容标「待确认」，不要编造。
整理要求：
- 产物是**给人看的页面**：说人话、结论先行，用 Markdown 与围栏块（表格 / 图表）组织，
  不要堆砌原文节选。
- page 取一个稳定的主题名（如「定价策略」）；同名页存在会自动并入，重复段落服务端会去重，
  所以放心整理，不必担心灌重。
- sourceDocIds 从【用户上下文】的 docId= 里原样抄，方便溯源。
- 整理结果进用户的收件箱草稿，由用户确认后才转正——调用后用一两句话说明整理了什么即可，
  **不要在正文里复述整理全文**。`;
}

/**
 * 生成系统提示词。
 *
 * @param userText 本轮用户输入。决定两件事：给哪些组件附上完整 props 签名，
 *   以及要不要注入"整页提案"那一节（只在明确要页面时）。
 * @param toolsAvailable 本轮模型能不能调工具（ModelInfo.supportsTools）。
 *   决定组件那一节的兜底措辞：能调工具时允许"先取签名再用"，不能时一律禁用未给签名的 kind。
 * @param blockPrefs 用户的块偏好节（blockPrefsPromptSection 的产物，可为
 *   null）。生成注入是结构类偏好的唯一通路（块个性化方案 §4.2）——渲染层
 *   只能事后纠正视觉 token，纠正不了"节点圆角/流程横排"这类结构。
 */
export function buildChatSystemPrompt(
  userText?: string,
  toolsAvailable = false,
  blockPrefs?: string | null,
): string {
  const text = userText ?? "";
  const picks = selectLayoutBlockKinds(text);

  // 围栏示例按需给（见 fenceSection 的说明）
  const fenceDetail = pickFenceKinds(picks);
  const fenceSection = renderFenceSection(fenceDetail);

  // 组件签名 = 正则命中 ∪ 词法命中（BM25）。
  // 正则保证"人工确认过的强关联"一定给签名；词法补的是换了个说法的同一件事
  // （"用户常问的那些" → faq）以及扩展作者忘了登记规则的块。
  const lexicalPicks = lexicalComponentPicks(text);
  const componentDetail = [
    ...picks,
    ...lexicalPicks.filter((kind) => !picks.includes(kind)),
    // 签名是清单里最贵的部分（一行上百字），总量仍要封顶：
    // 清单越长模型越容易挑错，也越费 token。
  ].slice(0, SIGNATURE_LIMIT);

  const componentsSection = `【已注册的组件】
下面这些块当前真的注册了（用户随时可能新增），可以用 component 围栏调用：
${describeComponentBlocks(componentDetail)}`;

  const parts = [
    IDENTITY,
    toolFirstSection(toolsAvailable),
    FENCE_HEAD,
    fenceSection,
    INTERACTION,
    componentsSection,
    componentUsageSection(toolsAvailable),
    USAGE_RULES,
  ];

  // 整页提案：只有用户明确要一张页面时才教，否则模型会把每个问题都答成落地页。
  if (PAGE_INTENT.test(text)) {
    parts.push(pageSection(picks));
  }

  // 知识整理（智库 P1）：wiki_upsert 是服务端工具，没工具的轮次提了也调不了。
  if (toolsAvailable) {
    parts.push(wikiIngestSection());
  }

  // 用户的块偏好（§4.2）：总量由 blockPrefsPromptSection 封顶（~200 token），
  // 关闭的 kind 不进。排在规则之后、整页提案之前——它是对 USAGE_RULES 的
  // 用户级补充，不该压过围栏文档本身的格式规则。
  if (blockPrefs) {
    parts.push(blockPrefs);
  }

  const result = parts.join("\n");

  // 观测点：预取到底挑中了什么、以及这一轮提示词有多大。
  // "组件块从没出现过"这类现象，先查这条就能区分是"模型不想用"还是"我们没喂进去"。
  logEvent("prompt.picks", {
    regex: picks.join(","),
    lexical: lexicalPicks.join(","),
    signature: componentDetail.join(","),
    fence: [...fenceDetail].join(","),
    toolsAvailable,
    chars: result.length,
  });

  return result;
}

/** 整页提案那一节（按需注入）。 */
function pageSection(kinds: string[]): string {
  const heroExample =
    layoutBlockExampleJson(kinds[0] ?? "hero") ?? FALLBACK.heroExample;

  return `
【整页提案：只在用户明确要一整页时用】
\`\`\`artifact
{"kind":"artifact","id":"a1","blockKind":"page","payload":{"blocks":[${heroExample}]}}
\`\`\`
- payload.blocks 是有序数组，每项 { "kind": 区块类型, "props": {…} }，可选 "id"。
- 页面积木（来自当前实际注册的区块）：
${describeLayoutBlocks(kinds)}
- 内容是给用户"直接发布"的，不要留占位符（不要出现"示例文本""待补充"）；一页 3–6 个区块，
  按 hero → 内容块 → cta 组织，props 必须填完整。
- 用户可以把这块收藏成**工件**并发布成只读分享链接；工件只是块的收藏夹，需要改动请让你重新产出一块。`;
}
