import { createOpenAICompatibleProvider } from "./openai-compatible";

/**
 * DeepSeek Provider。
 *
 * DeepSeek 官方对外暴露的是 OpenAI-兼容的 Chat Completions 流式接口（默认 baseUrl
 * 是 https://api.deepseek.com），因此本 Provider 完全可以复用通用 OpenAI-兼容工厂。
 * 这里只是显式列出默认模型，并允许用户通过 DEEPSEEK_BASE_URL 覆盖网关（便于代理场景）。
 *
 * 模型清单对齐官方「模型 & 价格」页（api-docs.deepseek.com/zh-cn/quick_start/pricing）：
 *   - deepseek-flash  → DeepSeek-V4.1-Flash，1M 上下文 / 384K 最大输出，支持图像理解
 *   - deepseek-v4-pro → DeepSeek-V4-Pro-0813，1M 上下文 / 384K 最大输出，不支持图像理解
 * 两者都支持思考模式与 Tool Calls。早期的 deepseek-chat / deepseek-reasoner 一代
 * 模型已下线，不要再用作默认值。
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
      id: "deepseek-v4-pro",
      // displayName 只放名字（列表一行要放得下），定位说明放 description，
      // 由选择器的悬停卡片展示。
      displayName: "DeepSeek V4 Pro",
      description: "旗舰推理模型，1M 上下文、384K 最大输出，带思考模式，不识别图像。",
      contextWindow: 1_048_576,
      supportsTools: true,
      supportsVision: false,
    },
    {
      id: "deepseek-flash",
      displayName: "DeepSeek V4.1 Flash",
      description: "默认模型：响应快、1M 上下文、384K 最大输出，支持图像理解。",
      contextWindow: 1_048_576,
      supportsTools: true,
      supportsVision: true,
    },
  ],
});