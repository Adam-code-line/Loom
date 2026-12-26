/**
 * 对话模型选项：Auto 哨兵、首屏兜底与目录解析。
 *
 * 「Auto」表达的是"用默认模型"这个意图，不是某个具体供应商：发送前由
 * `resolveChatModel` 按 /api/models 的目录解析成真实的 providerId / modelId，
 * 而会话里存的是**用户的选择本身**（可能仍是 auto），刷新后选择器还显示 Auto。
 *
 * 放在 lib 而不是组件里：服务端页面（/c/[id] 还原会话模型）与客户端选择器
 * 共用同一份哨兵值，两边各写一份字面量迟早会不一致。
 */
import type { ModelCatalog, ModelOption } from "./types";

/** Auto 的哨兵 id：providerId 与 modelId 都写它。 */
export const AUTO_MODEL_ID = "auto";

/** Auto 选项（选择器与首次进入的新会话默认值）。 */
export const AUTO_MODEL: ModelOption = {
  providerId: AUTO_MODEL_ID,
  providerDisplayName: "Auto",
  modelId: AUTO_MODEL_ID,
  modelDisplayName: "Auto",
};

export function isAutoModel(option: Pick<ModelOption, "modelId">): boolean {
  return option.modelId === AUTO_MODEL_ID;
}

/**
 * 静态兜底模型：**只在既没有服务端默认值、也没有模型目录时**才会用到。
 *
 * 正常链路下 Auto 的落点由服务端算（`model-option.server.ts` 的
 * `resolveDefaultChatModel`：第一个配好凭据的供应商的第一个模型）——
 * 公网只配了 qwen 就解析到 qwen-flash，本地只配了 DeepSeek 就解析到
 * deepseek-flash，不在客户端写死任何一家。这里保留 DeepSeek Flash 是为了
 * "目录没取到 + 服务端没给默认值"的极端降级（本地开发最常见）。
 *
 * modelId 必须与 lib/llm/providers/deepseek.ts 里 defaultModels 的 id 完全一致，
 * 否则选择器会显示成一个"模型不存在"的名字。
 */
export function defaultModelOption(): ModelOption {
  return {
    providerId: "deepseek",
    providerDisplayName: "DeepSeek",
    modelId: "deepseek-flash",
    modelDisplayName: "DeepSeek V4.1 Flash",
  };
}

/**
 * 把用户的选择解析成这一次请求真正要用的模型。
 *
 *   - 具体模型：原样返回（用户显式选的就按他选的走）；
 *   - Auto：目录未到时用 `fallback`（服务端算好的默认值，缺省静态兜底）；
 *     目录到达后，`fallback` 指向的供应商可用就继续用它，否则退到目录里
 *     第一个"已配置且有模型"的供应商。
 *
 * `fallback` 由服务端页面算好后传下来：目录是客户端异步拉的，首屏那几百毫秒
 * 里 Auto 也得落在一个**真的配了 Key** 的供应商上，否则会把请求发给没配置的
 * 默认供应商（表现是"一发消息就报未配置 API Key"）。
 */
export function resolveChatModel(
  option: ModelOption,
  catalog: ModelCatalog | null,
  fallback: ModelOption = defaultModelOption(),
): ModelOption {
  if (!isAutoModel(option)) return option;
  if (!catalog) return fallback;

  const usable = (provider: ModelCatalog["providers"][number]) =>
    provider.configured !== false && provider.models.length > 0;

  const preferred = catalog.providers.find(
    (p) => p.id === fallback.providerId && usable(p),
  );
  const provider = preferred ?? catalog.providers.find(usable);
  if (!provider) return fallback;

  const model =
    provider.models.find((m) => m.id === fallback.modelId) ?? provider.models[0];
  return {
    providerId: provider.id,
    providerDisplayName: provider.displayName,
    modelId: model.id,
    modelDisplayName: model.displayName ?? model.id,
  };
}
