/**
 * LLM 网关统一出口。
 *
 * 顶层代码（API 路由、UI 组件、扩展层脚本）只从这里导入 Provider 注册器与相关类型，
 * 不要直接 import 各个 providers/* 文件——这层封装是为了让"内置实现"与"扩展层"
 * 走完全相同的入口。
 */
export { registerBuiltinProviders } from "./providers";
export { createOpenAICompatibleProvider } from "./providers/openai-compatible";
export { parseSSE } from "./sse";
export type {
  ChatMessage,
  ChatOptions,
  ModelInfo,
  ProviderKind,
  ProviderSpec,
  StreamChunk,
} from "@/lib/extensions/types";