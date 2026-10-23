import { registerProvider } from "@/lib/extensions/registry";
import { BRAND_HEX, NEUTRAL_HEX } from "@/lib/theme/tokens";
import type {
  ChatMessage,
  ChatOptions,
  ProviderSpec,
  StreamChunk,
} from "@/lib/extensions/types";

/**
 * 扩展示例：离线演示 Provider（无需任何 API Key）。
 *
 * 为什么需要它：Loom 的核心卖点是"块协议 + 渲染管线 + 提升为工件"，但这条链路
 * 原本只有在配好真实供应商 Key 之后才能被看到。对一个刚克隆下来的仓库来说，
 * 这意味着"跑起来了但什么都演示不了"。本扩展补上这一环：
 *
 *   - 它把一段**预置内容**按 token 节奏流式吐出，形状与真实 Provider 完全一致
 *     （异步迭代 StreamChunk），因此整条下游链路（NDJSON 转发 → 客户端增量解析 →
 *     块调度 → 渲染）拿到的输入和真模型没有任何区别；
 *   - 预置内容刻意覆盖全部五类块：Markdown / 图表 / 自绘图 / 白名单组件 / 页面提案，
 *     其中页面提案可以直接点「提升为工件」进工作台精修。
 *
 * 它同时也是一个**扩展机制的活样例**：整个文件没有改动框架任何一行代码，
 * 只是 import 了 registerProvider 并在模块顶层调用。
 *
 * 注册策略：只在"一个真实供应商 Key 都没配"时注册。配好 Key 之后它自动消失，
 * 不会污染模型下拉框。判断在服务端进程完成即可——Provider 列表只被服务端消费
 * （/api/models、/api/chat、会话页还原模型），客户端渲染不读它。
 */

/** 只要其中任意一个存在，就说明用户已经配好了真实供应商，无需演示模式。 */
const REAL_PROVIDER_KEY_ENVS = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "DEEPSEEK_API_KEY",
  "CUSTOM_OPENAI_API_KEY",
];

function hasRealProviderConfigured(): boolean {
  // 客户端打包时 process.env 只保留 NEXT_PUBLIC_*，其余按 undefined 处理，因此这里安全。
  const env = typeof process === "undefined" ? undefined : process.env;
  if (!env) return false;
  return REAL_PROVIDER_KEY_ENVS.some((name) => Boolean(env[name]));
}

/* ----------------------------- 预置内容 ----------------------------- */

/** 五类块全览。围栏语法必须与 lib/chat/blocks-parser.ts 的正则严格对齐。 */
const SHOWCASE_LINES: string[] = [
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
  "多组数值的趋势与对比交给 `chart`。下面是最近 6 个月的会话量与工件产出：",
  "",
  "```chart",
  '{"kind":"chart","id":"demo-chart","chartType":"line","title":"Loom 近 6 个月使用趋势","data":[{"月份":"4月","会话":320,"工件":48},{"月份":"5月","会话":410,"工件":66},{"月份":"6月","会话":520,"工件":92},{"月份":"7月","会话":470,"工件":88},{"月份":"8月","会话":640,"工件":121},{"月份":"9月","会话":780,"工件":154}],"xKey":"月份","yKeys":["会话","工件"]}',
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
  '{"kind":"component","id":"demo-component","blockKind":"pricing-card","props":{"title":"Loom 订阅方案","plans":[{"name":"个人版","price":"¥0 / 月","features":["5 个会话","Markdown 流式渲染","内置 5 类块"]},{"name":"专业版","price":"¥39 / 月","features":["无限会话","全部 Provider","工件精修 + 发布分享","自定义扩展包"],"highlight":true},{"name":"团队版","price":"联系我们","features":["SSO 单点登录","私有化部署","审计日志","SLA 保障"]}]}}',
  "```",
  "",
  "### ④ 页面提案 → 提升为工件",
  "",
  "最后是 `artifact`。它代表「一整页内容」，点右上角「提升为工件」即可把它送进三栏工作台，",
  "在预览里看真实效果、用检视器逐块改文案与配色：",
  "",
  "```artifact",
  '{"kind":"artifact","id":"demo-artifact","blockKind":"page","payload":{"description":"Loom 产品落地页：Hero + 特性网格","blocks":[{"kind":"hero","props":{"eyebrow":"生成式 AI 工作台","title":"把对话，直接变成可发布的页面","subtitle":"多模型对话 · 块级富渲染 · 一键提升为工件精修","primaryCta":"免费开始","secondaryCta":"查看示例","align":"center"}},{"kind":"features","props":{"title":"为什么选择 Loom","subtitle":"对话是入口，工件是产出","items":[{"icon":"Layers","title":"块协议渲染","desc":"Markdown / 组件 / 图表 / 画布 / 工件五类块按 kind 流式调度。"},{"icon":"Blocks","title":"运行时扩展","desc":"区块、Provider、主题都走注册表，新增能力不必改框架代码。"},{"icon":"SlidersHorizontal","title":"工件精修","desc":"页面提案可提升为工件，在预览与检视器里逐块打磨。"}]}}]}}',
  "```",
  "",
  "---",
  "",
  "**接下来可以试试**：把上面那张卡片点开看看，或直接点「提升为工件」进工作台改一版。",
  "想让模型真的回答你的问题，就在 `.env.local` 里配一个 `DEEPSEEK_API_KEY` 或 `OPENAI_API_KEY` 再刷新。",
];

/** 纯文本对话模式：不塞围栏，用于演示最普通的 Markdown 通路。 */
function chitchatReply(messages: ChatMessage[]): string[] {
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const quoted = lastUser?.content.replace(/\s+/g, " ").trim().slice(0, 60) ?? "";

  const lines = [
    "**演示模式**：我并没有真的调用大模型，只是把一段预置文本按流式吐出来。",
    "",
  ];
  if (quoted) {
    lines.push(`你刚才问的是：「${quoted}」。`, "");
  }
  lines.push(
    "要拿到真实回答，最省事的做法是在项目根目录建一个 `.env.local`：",
    "",
    "```bash",
    "DEEPSEEK_API_KEY=sk-你的密钥",
    "```",
    "",
    "然后重启开发服务器。届时模型下拉框里会多出 DeepSeek 的模型，",
    "本演示 Provider 会自动消失 —— 这一过程不需要改动任何框架代码。",
  );
  return lines;
}

/* ----------------------------- 流式实现 ----------------------------- */

/** 把一整段文本切成大小不均的小片，模拟真实模型 token 到达的节奏。 */
async function* streamText(
  text: string,
  signal?: AbortSignal,
): AsyncIterable<StreamChunk> {
  const total = text.length;
  let index = 0;

  while (index < total) {
    if (signal?.aborted) return;
    // 步长在 3–8 个字符之间摆动，避免"均匀切块"带来的机械感。
    const step = 3 + (index % 6);
    yield { delta: text.slice(index, index + step) };
    index += step;
    // 12ms ≈ 每秒 60 多个片段，肉眼是连续吐字，又不至于让演示等太久。
    await new Promise((resolve) => setTimeout(resolve, 12));
  }

  yield {
    delta: "",
    done: true,
    usage: {
      // 演示模型的用量是估算值：中文约 2 字符 / token，输入按提问长度折算。
      inputTokens: Math.max(1, Math.round(text.length / 8)),
      outputTokens: Math.max(1, Math.round(total / 2)),
    },
  };
}

const demoProvider: ProviderSpec = {
  id: "demo",
  kind: "openai-compatible",
  displayName: "演示模式（无需 Key）",
  // 本来就不需要任何外部凭据，所以永远是"可用"的。
  isConfigured: () => true,

  listModels() {
    // supportsTools: true —— 演示 Provider 也要能走"工具产出块"这条路，
    // 否则没配 Key 的人永远看不到任务 3 的效果（真实模型才有工具）。
    return [
      {
        id: "demo-showcase",
        displayName: "演示 · 五类块全览",
        supportsTools: true,
      },
      { id: "demo-chat", displayName: "演示 · 纯文本对话", supportsTools: true },
    ];
  },

  async streamChat(opts: ChatOptions): Promise<AsyncIterable<StreamChunk>> {
    if (opts.model === "demo-chat") {
      return streamText(chitchatReply(opts.messages).join("\n"), opts.signal);
    }
    return showcaseWithToolCall(opts);
  },
};

/**
 * 演示"块由工具产出"这条链路。
 *
 * 真实模型会自己在流里插一个 tool_calls；这里没有模型，就**照着同样的形状
 * 手动造一次调用**——下游（/api/chat 的工具循环 → 服务端生成围栏 → 客户端解析）
 * 收到的输入与真模型完全一致，因此没配 Key 也能验证整条链路。
 *
 * 注意：产出的围栏不是这里拼的。这里只给"调用意图"，围栏由服务端用
 * serializeBlockFence 生成 —— 这正是任务 3 要表达的分工。
 */
async function* showcaseWithToolCall(
  opts: ChatOptions,
): AsyncIterable<StreamChunk> {
  yield* streamText(SHOWCASE_LINES.join("\n"), opts.signal);

  const hasEmitTable = (opts.tools ?? []).some((t) => t.name === "emit_table");
  if (!hasEmitTable) return;

  yield* streamText(
    [
      "",
      "---",
      "",
      "### ⑤ 表格块（由工具产出）",
      "",
      "上面四类块都是**模型手写围栏**的结果。下面这张表走的是另一条路：模型调用 "
        + "`emit_table` 工具、只填结构化参数，围栏由服务端生成 —— 不会再出现"
        + "「把裸 JSON 贴在正文里」这类手写失误。",
      "",
    ].join("\n"),
    opts.signal,
  );

  yield {
    delta: "",
    toolCall: {
      id: "call_demo_table",
      name: "emit_table",
      args: {
        title: "三种接入方式对比",
        caption: "由 emit_table 工具产出",
        columns: ["方式", "成本", "上线周期", "适用"],
        data: [
          { 方式: "手写围栏", 成本: "低", 上线周期: "即时", 适用: "一次性展示" },
          { 方式: "工具产出", 成本: "低", 上线周期: "即时", 适用: "任何结构化数据" },
          { 方式: "接外部数据源", 成本: "中", 上线周期: "1–2 天", 适用: "真实业务数据" },
        ],
      },
    },
  };
}

if (!hasRealProviderConfigured()) {
  registerProvider(demoProvider);
}
