import { logEvent } from "@/lib/observability";

/**
 * 文档写后归属信号（领域端口）。
 *
 * 依赖方向：Agent 单向依赖 Wiki / 文档领域，写路径（路由、语义流水线）不再
 * 直接 import Agent。写入点只发信号，订阅者（Agent 的 `compile-signal.ts`）
 * 在启动时注册；没有订阅者时信号自然丢弃（归属判定是旁路，不阻塞写入）。
 *
 * 订阅表挂在 globalThis 上：Next.js 的 instrumentation 与 Route Handler
 * 不共享模块实例（同 observability sink 的处置），全局表保证注册对写路径可见。
 */

export type MembershipReason = "published" | "import" | "tags" | "proposal";

export type MembershipSignalHandler = (
  ownerId: string,
  docId: string,
  reason: MembershipReason,
) => void | Promise<void>;

declare global {
  // eslint-disable-next-line no-var
  var __loomMembershipSignalHandlers: Set<MembershipSignalHandler> | undefined;
}

function handlers(): Set<MembershipSignalHandler> {
  globalThis.__loomMembershipSignalHandlers ??= new Set();
  return globalThis.__loomMembershipSignalHandlers;
}

/** 注册归属信号订阅者（幂等：同一函数重复注册只留一份）。 */
export function onMembershipSignal(handler: MembershipSignalHandler): void {
  handlers().add(handler);
}

/** 发出归属信号：fire-and-forget，订阅者异常只留痕，不影响文档写入。 */
export function emitMembershipSignal(
  ownerId: string,
  docId: string,
  reason: MembershipReason,
): void {
  for (const handler of handlers()) {
    try {
      void Promise.resolve(handler(ownerId, docId, reason)).catch((e) => {
        logEvent("wiki.membership", {
          reason,
          docId,
          outcome: "handler_error",
          message: e instanceof Error ? e.message.slice(0, 200) : String(e),
        });
      });
    } catch (e) {
      logEvent("wiki.membership", {
        reason,
        docId,
        outcome: "handler_error",
        message: e instanceof Error ? e.message.slice(0, 200) : String(e),
      });
    }
  }
}
