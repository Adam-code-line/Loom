import { createOpenAICompatibleProvider } from "./openai-compatible";

/**
 * OpenAI 官方 Provider。OpenAI 本身就是 OpenAI-兼容协议的源头，
 * 所以直接复用通用实现即可。这里只是把它固定到 OpenAI 官方的 baseUrl 与默认模型。
 */
export const openaiProvider = createOpenAICompatibleProvider({
  id: "openai",
  kind: "openai",
  displayName: "OpenAI",
  baseUrl: "https://api.openai.com/v1",
  apiKeyEnv: "OPENAI_API_KEY",
  defaultModels: [
    {
      id: "gpt-4o",
      displayName: "GPT-4o",
      contextWindow: 128_000,
      supportsTools: true,
      supportsVision: true,
    },
    {
      id: "gpt-4o-mini",
      displayName: "GPT-4o mini",
      contextWindow: 128_000,
      supportsTools: true,
      supportsVision: true,
    },
    {
      id: "gpt-4-turbo",
      displayName: "GPT-4 Turbo",
      contextWindow: 128_000,
      supportsTools: true,
      supportsVision: true,
    },
    {
      id: "o1-mini",
      displayName: "o1 mini",
      contextWindow: 128_000,
      supportsTools: false,
    },
  ],
});