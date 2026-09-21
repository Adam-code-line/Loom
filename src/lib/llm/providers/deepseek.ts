import { createOpenAICompatibleProvider } from "./openai-compatible";

/**
 * DeepSeek Provider。
 *
 * DeepSeek 官方对外暴露的是 OpenAI-兼容的 Chat Completions 流式接口（默认 baseUrl
 * 是 https://api.deepseek.com），因此本 Provider 完全可以复用通用 OpenAI-兼容工厂。
 * 这里只是显式列出默认模型，并允许用户通过 DEEPSEEK_BASE_URL 覆盖网关（便于代理场景）。
 */
export const deepseekProvider = createOpenAICompatibleProvider({
  id: "deepseek",
  // DeepSeek 用 OpenAI-兼容协议，所以 kind 填 'openai-compatible'。
  kind: "openai-compatible",
  displayName: "DeepSeek",
  // 默认值仅在 Node 进程首次评估本模块时计算一次；用户如果设了 DEEPSEEK_BASE_URL，
  // 通过 openai-compatible 工厂内部读取即可生效。
  baseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
  apiKeyEnv: "DEEPSEEK_API_KEY",
  defaultModels: [
    {
      id: "deepseek-chat",
      displayName: "DeepSeek V3 Chat",
      contextWindow: 64_000,
      supportsTools: true,
    },
    {
      id: "deepseek-reasoner",
      displayName: "DeepSeek R1 推理",
      contextWindow: 64_000,
      supportsTools: false,
    },
  ],
});