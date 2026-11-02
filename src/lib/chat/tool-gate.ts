/**
 * 「这一对 provider + model 到底吃不吃 tools」的**进程内记忆**。
 *
 * 背景：`ModelInfo.supportsTools` 是**声明**，而自定义网关的声明往往不存在
 * （`CUSTOM_OPENAI_MODELS` 里只有 id，我们探测不到它背后是谁）。`/api/chat`
 * 的对策是"让请求自己证明"：带 tools 发出去，被拒就去掉工具重试一次。
 *
 * 但**只重试不记忆**是有成本的：`toolDefs` 是每轮新建的局部变量，清掉只作用于
 * 本轮——下一个请求又会带着 tools 撞一次 400，每次都白花一个往返。
 * 所以这里记一份**负向缓存**：第一次试错之后，同一个 provider + model 直接按
 * "不支持"走，直到进程重启（重启后重新试一次，网关换了就有了）。
 *
 * 只记 **4xx**：那是"网关不接受这个请求形状"，结论稳定；
 * 5xx / 网络错误是暂时故障，不能因为抖一下就把工具永久关掉。
 */

/** key 用 `provider::model` 拼：同一模型名在不同网关上能力可以不一样。 */
const rejected = new Map<string, true>();

const keyOf = (providerId?: string, model?: string): string =>
  `${providerId ?? "?"}::${model ?? "?"}`;

/** 这一对之前被 4xx 拒过吗？ */
export function isToolsRejected(providerId?: string, model?: string): boolean {
  return rejected.has(keyOf(providerId, model));
}

/** 记住一次拒绝（只该传 4xx，见 `isGatewayRejection`）。 */
export function rememberToolsRejected(
  providerId?: string,
  model?: string,
): void {
  rejected.set(keyOf(providerId, model), true);
}

/**
 * 这个错误值不值得记下来？
 *
 * Provider 把失败包成 `[id] 聊天流请求失败：HTTP 400 …`，所以认状态码。
 * 4xx = 请求被网关拒绝（多半就是不认 tools 字段）；其余（5xx / 超时 / 网络）
 * 是暂时故障，下一轮该照常带工具。
 */
export function isGatewayRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /HTTP 4\d\d/.test(message);
}

/** 清空记忆（测试用；生产不需要——重启进程本来就是空的）。 */
export function resetToolsRejected(): void {
  rejected.clear();
}
