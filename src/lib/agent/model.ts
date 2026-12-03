import { ensureExtensions } from "@/lib/extensions/loader";
import { getProvider, listProviders } from "@/lib/extensions/registry";

/**
 * Agent 任务的模型选择（A0）。
 *
 * 任务必须能调工具（finish_task 是强制终态），所以选型规则只有一条：
 * **supportsTools === true**。优先级：
 *   1. 建任务时显式指定（A1 的任务台/模板卡走这条）；
 *   2. 环境变量 LOOM_AGENT_PROVIDER / LOOM_AGENT_MODEL（自托管运维的口子）；
 *   3. 第一个已配置 Key 的 Provider 的第一个工具型模型。
 *
 * 刻意不读 ModelConfig.isDefault：那张表是"聊天模型偏好"，
 * 任务是后台批量作业、成本敏感，宁可显式配置（LOOM_AGENT_*）也不猜。
 */

export interface AgentModelChoice {
  providerId: string;
  modelId: string;
}

/** 校验一个显式选择是否可用；返回错误文案（null = 通过）。 */
export async function checkAgentModel(
  providerId: string,
  modelId: string,
): Promise<string | null> {
  ensureExtensions();
  const provider = getProvider(providerId);
  if (!provider) return `未注册的 Provider："${providerId}"`;
  const models = (await Promise.resolve(provider.listModels())) ?? [];
  const model = models.find((m) => m.id === modelId);
  if (!model) return `模型不在可用清单："${modelId}"`;
  if (model.supportsTools !== true) {
    return `模型不支持工具调用："${modelId}"（Agent 任务必须能调 finish_task）`;
  }
  return null;
}

/** 解析默认任务模型；没有可用工具型模型时返回 null（由调用方给出可操作的报错）。 */
export async function resolveAgentModel(): Promise<AgentModelChoice | null> {
  ensureExtensions();
  const envProvider = process.env.LOOM_AGENT_PROVIDER;
  const envModel = process.env.LOOM_AGENT_MODEL;

  for (const provider of listProviders()) {
    if (provider.isConfigured?.() === false) continue;
    if (envProvider && provider.id !== envProvider) continue;
    const models = (await Promise.resolve(provider.listModels())) ?? [];
    const pick = envModel
      ? models.find((m) => m.id === envModel)
      : models.find((m) => m.supportsTools === true);
    if (pick?.supportsTools === true) {
      return { providerId: provider.id, modelId: pick.id };
    }
  }
  return null;
}
