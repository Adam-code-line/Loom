import { createOpenAICompatibleProvider } from "./openai-compatible";

/**
 * Google Gemini Provider。
 *
 * 走的是 Google 官方的 OpenAI 兼容端点（generativelanguage.googleapis.com/v1beta/openai），
 * 而不是 v1beta 原生 generateContent —— 原生协议是另一套请求体 / 流式帧格式，
 * 单独写适配器除了多一大坨样板之外没有任何收益，而兼容端点已经是 Google 正式支持的
 * 长期接口。真正需要原生能力（如原生多模态 parts）时再补 kind: 'google' 的独立实现。
 *
 * API Key 同时接受 GEMINI_API_KEY / GOOGLE_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY：
 * 三个名字在实际项目里都很常见（第三个是 Vercel AI SDK 生态的习惯命名，
 * 本项目早期的 .env.local.example 里也写的是它），让用户不必先读文档确认该填哪一个。
 */
export const googleProvider = createOpenAICompatibleProvider({
  id: "google",
  kind: "openai-compatible",
  displayName: "Google Gemini",
  baseUrl:
    process.env.GOOGLE_BASE_URL ||
    "https://generativelanguage.googleapis.com/v1beta/openai",
  apiKeyEnv: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
  defaultModels: [
    {
      id: "gemini-3.1-pro",
      displayName: "Gemini 3.1 Pro",
      contextWindow: 1_048_576,
      supportsTools: true,
      supportsVision: true,
    },
    {
      id: "gemini-3.6-flash",
      displayName: "Gemini 3.6 Flash",
      contextWindow: 1_048_576,
      supportsTools: true,
      supportsVision: true,
    },
    {
      id: "gemini-3.5-flash-lite",
      displayName: "Gemini 3.5 Flash Lite",
      contextWindow: 1_048_576,
      supportsTools: true,
      supportsVision: true,
    },
  ],
});
