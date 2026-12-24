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
 * 首屏兜底模型（目录到达前、Auto 解析时的默认候选）。
 *
 * 选 flash 而不是 pro：旗舰模型（deepseek-v4-pro）带思考模式，首 token 常常要等
 * 十几秒，而思考期间的输出走 `delta.reasoning_content`，解析器只读 `delta.content`
 * （见 lib/llm/providers/openai-compatible.ts），那段时间界面上一个字都没有。
 * 默认给响应更快的 flash，需要更长推理的用户在下拉里自己切 pro。
 *
 * modelId 必须与 lib/llm/providers/deepseek.ts 里 defaultModels 的 id 完全一致，
 * 否则选择器会显示成一个"模型不存在"的名字。
 */
export function defaultModelOption(): ModelOption {
  return {
    providerId: "deepseek",
    providerDisplayName: "DeepSeek",
    modelId: "deepseek-flash",
    modelDisplayName: "DeepSeek V4.1 Flash（1M 上下文 · 含图像理解）",
  };
}

/**
 * 把用户的选择解析成这一次请求真正要用的模型。
 *
 *   - 具体模型：原样返回（用户显式选的就按他选的走）；
 *   - Auto：目录未到时用首屏兜底；目录到达后优先默认供应商（DeepSeek），
 *     它没配 Key 再退到第一个"已配置且有模型"的供应商。
 */
export function resolveChatModel(
  option: ModelOption,
  catalog: ModelCatalog | null,
): ModelOption {
  if (!isAutoModel(option)) return option;

  const fallback = defaultModelOption();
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
