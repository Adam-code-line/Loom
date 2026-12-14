/**
 * 一次性文本补全（非 Agent 循环）。
 *
 * 语义摘要（context/semantics）与分区导语（wiki/index-intro）同属一类后台派生
 * 任务：读一段上下文 → 让模型生成一段短文本 → 落库。它们只需要 streamChat
 * 拼全文，不需要工具循环。模型选择口径也共用：
 * 显式环境变量（"providerId/modelId"）优先，否则取第一个已配置 provider 的第
 * 一个模型；一个都没有 → null，调用方静默跳过。
 */
import { getProvider, listProviders } from "@/lib/extensions";
import { ensureExtensions } from "@/lib/extensions/loader";
import type { ChatMessage, ChatOptions } from "@/lib/extensions/types";

export interface ResolvedTextModel {
  providerId: string;
  model: string;
}

/**
 * Registry 必须在本 bundle 里确定就绪：instrumentation 的模块实例与 Route
 * Handler 不共享内存（见 loader.ts 顶注），而这些任务被多条路由调用——在
 * 唯一读 Registry 的函数里确保一次（幂等），比在每条路由里各写一遍可靠。
 * 缺了这步的现象：模型明明配好了（/api/models 显示 configured），生成却报
 * no_model。
 */
export async function resolveDefaultModel(
  envVar?: string,
): Promise<ResolvedTextModel | null> {
  ensureExtensions();
  const explicit = envVar ? process.env[envVar] : undefined;
  if (explicit) {
    const [providerId, ...rest] = explicit.split("/");
    const model = rest.join("/");
    if (providerId && model && getProvider(providerId)) {
      return { providerId, model };
    }
  }
  for (const provider of listProviders()) {
    if (!provider.isConfigured?.()) continue;
    const models = await provider.listModels();
    if (models.length > 0) return { providerId: provider.id, model: models[0].id };
  }
  return null;
}

export interface CompleteTextOptions {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

/**
 * 一次流式补全拼成全文（provider 接口只有 streamChat，见 types.ts ChatOptions）。
 *
 * 注意：思考型模型（如 DeepSeek V4 系列，默认开思考）的思考 token 也计入
 * 输出预算——预算太小会出现"全文为空"（思考耗尽预算，答案没生成）。
 * 调小 maxTokens 前先确认目标模型不默认开思考。
 */
export async function completeText(
  model: ResolvedTextModel,
  messages: ChatMessage[],
  options: CompleteTextOptions = {},
): Promise<string> {
  const provider = getProvider(model.providerId);
  if (!provider) throw new Error(`provider 不存在：${model.providerId}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);
  try {
    const stream = await provider.streamChat({
      model: model.model,
      messages,
      temperature: options.temperature ?? 0.2,
      maxTokens: options.maxTokens ?? 2048,
      signal: controller.signal,
    } satisfies ChatOptions);
    let text = "";
    for await (const chunk of stream) {
      if (chunk.delta) text += chunk.delta;
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}
