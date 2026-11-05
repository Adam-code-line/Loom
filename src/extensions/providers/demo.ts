import { registerProvider } from "@/lib/extensions/registry";
import { SHOWCASE_LINES, TABLE_OUTRO_LINES } from "@/content/demo-script";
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

  yield* streamText(TABLE_OUTRO_LINES.join("\n"), opts.signal);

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
