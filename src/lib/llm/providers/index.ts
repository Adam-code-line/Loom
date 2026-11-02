import { registerProvider } from "@/lib/extensions/registry";
import { openaiProvider } from "./openai";
import { anthropicProvider } from "./anthropic";
import { deepseekProvider } from "./deepseek";
import { googleProvider } from "./google";
import { createOpenAICompatibleProvider } from "./openai-compatible";

/**
 * 默认内置 Provider 一览。顺序就是用户在「模型设置」里看到的顺序；首个启用的 Provider
 * 会被自动选为新会话的默认模型（具体选人逻辑见 lib/llm/default-model.ts）。
 *
 * 当前内置（按需启用，未配置 API Key 时 listModels 仍返回默认模型，但尝试聊天会报错）：
 *   - OpenAI 官方（OPENAI_API_KEY）
 *   - Anthropic 官方（ANTHROPIC_API_KEY）
 *   - Google Gemini（GEMINI_API_KEY / GOOGLE_API_KEY）
 *   - DeepSeek（DEEPSEEK_API_KEY）
 *   - 自定义 OpenAI-兼容网关（CUSTOM_OPENAI_BASE_URL / CUSTOM_OPENAI_API_KEY /
 *     CUSTOM_OPENAI_MODELS）
 *
 * 用户也可以在 src/extensions/providers/ 下添加自己的 Provider spec。
 */
const customProvider = createOpenAICompatibleProvider({
  id: "custom-openai-compatible",
  kind: "openai-compatible",
  displayName: "自定义 OpenAI-兼容",
  baseUrl: process.env.CUSTOM_OPENAI_BASE_URL || "http://localhost:11434/v1",
  apiKeyEnv: "CUSTOM_OPENAI_API_KEY",
  modelEnv: "CUSTOM_OPENAI_MODELS",
  // 自定义网关的模型支不支持工具，我们探测不到（内置厂家能写死在 defaultModels 里），
  // 所以交给用户声明：`CUSTOM_OPENAI_SUPPORTS_TOOLS=1` 才给 emit_* / describe_component。
  // 默认关 = 保持"模型手写围栏"那条路。声明错了也不会坏：网关不认 tools 会 400，
  // /api/chat 去掉工具重试一次并记住结论（见 lib/chat/tool-gate.ts）。
  modelSupportsToolsEnv: "CUSTOM_OPENAI_SUPPORTS_TOOLS",
  defaultModels: [], // 用户没配模型时为空，让 ModelSwitcher 提示"未配置"
});

/**
 * 把内置 Provider 全部注册到中央 Registry。
 * 该函数会在 instrumentation.ts 启动钩子里执行一次，确保服务端任何位置调用
 * listProviders() / getProvider() 都能拿到完整列表。
 */
export function registerBuiltinProviders(): void {
  registerProvider(openaiProvider);
  registerProvider(anthropicProvider);
  registerProvider(googleProvider);
  registerProvider(deepseekProvider);
  registerProvider(customProvider);
}