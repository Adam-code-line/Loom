import { BRAND_HEX, NEUTRAL_HEX } from "@/lib/theme/tokens";

/**
 * 演示剧本：五类块全览的预置文本。
 *
 * 唯一消费者：`extensions/providers/demo.ts`（服务端）——把它按 token 节奏
 * 流式吐出，作为"离线演示 Provider"的回复；没配 Key 时对话页的演示模式
 * 播的就是它。首页在 P5 已不再本地回放剧本（交互演示换成织机画布，
 * 见 docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md §5）。
 *
 * 围栏语法必须与 lib/chat/blocks-parser.ts 的正则严格对齐。工件整页线
 * 退役后剧本里不再有 artifact 围栏（docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md §2）。
 *
 * 这个文件必须是纯数据 + 纯函数：客户端 bundle 不应直接 import 它，
 * 不允许牵进任何服务端依赖（registerProvider、db、node API）。
 */

/** 五类块全览正文。 */
export const SHOWCASE_LINES: string[] = [
  "你现在看到的是 **Loom 演示模式** 的输出。",
  "",
  "它不访问任何外部模型，而是把一段预置内容按 token 节奏流式吐出来 —— 目的是让你在**一个 API Key 都没配**的情况下，",
  "也能看到完整的「块协议 → 流式传输 → 五类渲染器」链路真实工作。",
  "",
  "在 `.env.local` 里填上任意一个供应商的 Key，这个演示 Provider 会自动从模型列表中消失。",
  "",
  "## 块协议全览",
  "",
  "Loom 的回复不是纯文本，而是一条 **块序列**。模型用围栏声明块的类型，围栏内是 JSON；",
  "解析器逐块校验，校验失败的围栏会安全地退化成普通文本，所以坏 JSON 不会把整条对话打崩。",
  "",
  "### ① 图表块",
  "",
  "多组数值的趋势与对比交给 `chart`。下面是最近 6 个月的会话量与文档沉淀：",
  "",
  "```chart",
  '{"kind":"chart","id":"demo-chart","chartType":"line","title":"Loom 近 6 个月使用趋势","data":[{"月份":"4月","会话":320,"文档":48},{"月份":"5月","会话":410,"文档":66},{"月份":"6月","会话":520,"文档":92},{"月份":"7月","会话":470,"文档":88},{"月份":"8月","会话":640,"文档":121},{"月份":"9月","会话":780,"文档":154}],"xKey":"月份","yKeys":["会话","文档"]}',
  "```",
  "",
  "### ② 自绘图块",
  "",
  "流程、结构、示意图交给 `canvas`。它是一组 SVG 绘图指令（rect / circle / line / text / arrow），",
  "体积接近于零，且能随主题一起换肤：",
  "",
  "```canvas",
  // 演示图的配色同样取自统一 token：三个方框用同一色阶的相邻步进，
  // 于是"流程从左到右逐步加深"这件事是被色阶保证的，而不是手工挑三个好看的颜色。
  `{"kind":"canvas","id":"demo-canvas","width":680,"height":300,"ops":[{"op":"rect","x":24,"y":110,"w":140,"h":72,"fill":"${BRAND_HEX[50]}","stroke":"${BRAND_HEX[200]}"},{"op":"text","x":54,"y":152,"text":"用户输入","size":14,"fill":"${BRAND_HEX[900]}"},{"op":"arrow","x1":168,"y1":146,"x2":236,"y2":146,"stroke":"${BRAND_HEX[500]}"},{"op":"rect","x":240,"y":110,"w":150,"h":72,"fill":"${BRAND_HEX[100]}","stroke":"${BRAND_HEX[300]}"},{"op":"text","x":268,"y":152,"text":"块构建器","size":14,"fill":"${BRAND_HEX[900]}"},{"op":"arrow","x1":394,"y1":146,"x2":462,"y2":146,"stroke":"${BRAND_HEX[500]}"},{"op":"rect","x":466,"y":110,"w":180,"h":72,"fill":"${BRAND_HEX[200]}","stroke":"${BRAND_HEX[400]}"},{"op":"text","x":494,"y":152,"text":"五类渲染器","size":14,"fill":"${BRAND_HEX[900]}"},{"op":"circle","cx":556,"cy":52,"r":26,"fill":"${BRAND_HEX[600]}","stroke":"${BRAND_HEX[700]}"},{"op":"text","x":540,"y":58,"text":"SSE","size":13,"fill":"${NEUTRAL_HEX[0]}"},{"op":"line","x1":556,"y1":78,"x2":556,"y2":110,"stroke":"${BRAND_HEX[300]}"},{"op":"text","x":24,"y":228,"text":"token 流 → 增量重组 → 按 kind 调度渲染","size":13,"fill":"${NEUTRAL_HEX[500]}"}]}`,
  "```",
  "",
  "### ③ 组件块（来自用户扩展）",
  "",
  "`component` 会在注册表里按 `blockKind` 二次查找渲染器。下面这张定价卡来自",
  "`src/extensions/blocks/pricing-card.tsx` —— 它是**用户扩展块**，框架代码里没有任何一处提到它：",
  "",
  "```component",
  '{"kind":"component","id":"demo-component","blockKind":"pricing-card","props":{"title":"Loom 订阅方案","plans":[{"name":"个人版","price":"¥0 / 月","features":["5 个会话","Markdown 流式渲染","内置 5 类块"]},{"name":"专业版","price":"¥39 / 月","features":["无限会话","全部 Provider","文档定稿 + 发布分享","自定义扩展包"],"highlight":true},{"name":"团队版","price":"联系我们","features":["SSO 单点登录","私有化部署","审计日志","SLA 保障"]}]}}',
  "```",
  "",
  "### ④ 定稿成文档",
  "",
  "聊出来的结论不该散在对话里。每一条回答右上角都有「存为文档」——把这条回答的原文",
  "（含块围栏）定格成一篇可搜索、可继续写、可导出的稿子，之后对话怎么变都不影响它。",
  "",
  "**接下来可以试试**：把上面那张卡片点开看看，或者把这条回答存成文档翻一翻。",
  "想让模型真的回答你的问题，就在 `.env.local` 里配一个 `DEEPSEEK_API_KEY` 或 `OPENAI_API_KEY` 再刷新。",
];

/** 表格段落：演示"块由工具产出"这条路。demo Provider 用 toolCall 帧走真实
 *  工具链——emit_table 的参数在 `extensions/providers/demo.ts` 里定义，
 *  围栏由服务端 serializeBlockFence 生成。 */
export const TABLE_OUTRO_LINES: string[] = [
  "",
  "---",
  "",
  "### ⑤ 表格块（由工具产出）",
  "",
  "上面四类块都是**模型手写围栏**的结果。下面这张表走的是另一条路：模型调用 "
    + "`emit_table` 工具、只填结构化参数，围栏由服务端生成 —— 不会再出现"
    + "「把裸 JSON 贴在正文里」这类手写失误。",
  "",
];
