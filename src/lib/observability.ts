/**
 * 结构化事件日志 —— 可观测性的最小实现。
 *
 * 为什么需要它：这套系统里有好几处**静默失效**，开发者这边看不到任何痕迹：
 *
 *   - 模型手写围栏写坏了 → 退化成源码文本，用户看到一坨 JSON，服务端零日志；
 *   - 组件签名预取没命中 → 模型不用那个组件，看起来像"模型不想用"，
 *     实际是"我们没给它形状"；
 *   - `emit_component` props 校验失败 → 回传给模型自愈了，但我们不知道它失败过几次。
 *
 * 没有这些事件，"要不要给组件加 keywords"、"提示词该不该再瘦身"这类判断
 * 就只能靠拍脑袋。所以先有事件，再谈调优。
 *
 * 约定：
 *
 *   - 一行一条 JSON，前缀 `[loom]`，便于 `grep "[loom]" | jq`；
 *   - **只记结构与原因，不记内容**：不落用户正文、不落 props 的具体文案；
 *   - 日志失败绝不影响主流程（全部包 try/catch）。
 */

export type LoomEvent =
  /** 本轮有没有带工具、带了几个（含"网关不认 tools 而回落"）。 */
  | "chat.tools"
  /** 一次工具调用的结果：产出块 / 回传文字 / 参数写错 / 工具不存在 / 执行异常。 */
  | "tool.call"
  /** describe_component：查了哪些 kind、哪些没注册。 */
  | "component.describe"
  /** emit_component：成功产出 / props 校验失败 / blockKind 未注册。 */
  | "component.emit"
  /** 围栏解析失败 → 退化成源码文本（静默降级的计数点）。 */
  | "block.degraded"
  /** 提示词预取挑中了哪些 kind（客户端，仅开发模式）。 */
  | "prompt.picks";

/** 只输出一次的 key 集合：流式期间同一条坏围栏会被反复解析，不能每帧都打。 */
const SEEN = new Set<string>();
const SEEN_MAX = 1000;

/**
 * 是否输出。
 *
 * 服务端每轮就几条，值得一直留着（自部署时排障就靠它）；
 * 客户端只在开发模式输出——生产环境往用户控制台刷日志不合适。
 */
function enabled(): boolean {
  return typeof window === "undefined" || process.env.NODE_ENV !== "production";
}

function write(event: LoomEvent, fields: Record<string, unknown>): void {
  console.info(
    `[loom] ${JSON.stringify({ t: new Date().toISOString(), event, ...fields })}`,
  );
}

/** 打一条事件。 */
export function logEvent(
  event: LoomEvent,
  fields: Record<string, unknown> = {},
): void {
  if (!enabled()) return;
  try {
    write(event, fields);
  } catch {
    // 日志写不出来（比如字段里有循环引用）也不能拖累主流程。
  }
}

/**
 * 同一个 key 只打一次。
 *
 * 给"流式期间会被反复求值"的事件用：一条坏围栏在整个流式过程中会被重解析几十次，
 * 每次都打一条等于刷爆控制台，而我们关心的只是"它发生过 + 原因是什么"。
 */
export function logEventOnce(
  key: string,
  event: LoomEvent,
  fields: Record<string, unknown> = {},
): void {
  if (SEEN.has(key)) return;
  // 兜底：长期运行的进程里 key 会无限增长，超了就整体丢弃重新计数。
  if (SEEN.size >= SEEN_MAX) SEEN.clear();
  SEEN.add(key);
  logEvent(event, fields);
}
