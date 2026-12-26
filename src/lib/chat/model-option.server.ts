/**
 * 服务端解析对话的「默认模型」，并负责把库里存的 (providerId, modelId) 还原成
 * 下拉框需要的展示信息。
 *
 * 默认模型的口径**与后台派生任务一致**（`lib/llm/oneshot.ts` 的
 * `resolveDefaultModel`）：第一个配好凭据、且有模型的供应商的第一个模型。
 * 不在客户端写死某一家——公网只配了 qwen（`CUSTOM_OPENAI_*`）时默认就是
 * `qwen-flash`，本地只配了 DeepSeek 时才是 `deepseek-flash`。
 *
 * 由 `/c/new` 与 `/c/[id]` 两个页面在服务端算好、作为 `fallbackModel` 传给
 * ChatPanel：模型目录（`GET /api/models`）是客户端异步拉的，首屏那几百毫秒里
 * Auto 也必须落在一个真的可用的模型上，否则会把请求发给没配 Key 的供应商。
 */
import { getProvider } from "@/lib/extensions/registry";
import { ensureExtensions } from "@/lib/extensions/loader";
import { resolveDefaultModel } from "@/lib/llm/oneshot";

import { AUTO_MODEL, AUTO_MODEL_ID } from "./model-option";
import type { ModelOption } from "./types";

/**
 * 把一个 (providerId, modelId) 还原成选择器要的展示信息。
 *
 * 若该 Provider 已从扩展里移除（或模型下线），退化为只带 id 的最小选项——
 * 下拉框会直接显示 id，用户仍然看得出"这个会话用的是哪个已不可用的模型"，
 * 而不是看到一个空白下拉框却不知道为什么。
 */
export async function resolveModelOption(
  providerId: string,
  modelId: string,
): Promise<ModelOption> {
  // Auto 是会话里合法存下来的一种选择（用默认模型），不去 Registry 里查。
  if (providerId === AUTO_MODEL_ID) return AUTO_MODEL;
  ensureExtensions();
  const provider = getProvider(providerId);
  // listModels 允许同步或异步实现（见 ProviderSpec），统一用 Promise.resolve 兼容。
  const models = provider ? await Promise.resolve(provider.listModels()) : [];
  const info = models.find((m) => m.id === modelId);

  return {
    providerId,
    providerDisplayName: provider?.displayName ?? providerId,
    modelId,
    modelDisplayName: info?.displayName ?? modelId,
  };
}

/**
 * Auto 在首屏的落点：第一个已配置供应商的第一个模型。
 *
 * 一个可用供应商都没有时返回 null，调用方（ChatPanel）退回静态兜底
 * （`defaultModelOption()`）——那种情况下聊天本来也发不出去。
 */
export async function resolveDefaultChatModel(): Promise<ModelOption | null> {
  const resolved = await resolveDefaultModel();
  if (!resolved) return null;
  const provider = getProvider(resolved.providerId);
  if (!provider) return null;

  const models = (await Promise.resolve(provider.listModels())) ?? [];
  const info = models.find((m) => m.id === resolved.model);
  return {
    providerId: provider.id,
    providerDisplayName: provider.displayName,
    modelId: resolved.model,
    modelDisplayName: info?.displayName ?? resolved.model,
  };
}
