/**
 * 可观测性的**服务端**那一半：把 AsyncLocalStorage 注册进门面层。
 *
 * 为什么单独一个文件：
 *   `node:async_hooks` 是服务端专用模块，而 `observability.ts` 会被打进客户端
 *   bundle（system-prompt 在浏览器里也打事件）。在门面层里静态 import 它，
 *   客户端构建会失败或引入 polyfill。所以门面层只声明 `TurnStore` 接口，
 *   真正的实现由本文件在**服务端模块加载时**装进去。
 *
 * 谁 import 它：`/api/chat/route.ts`（服务端专用，不会进客户端）。
 * P1 接 pino 时，`instrumentation.ts` 也会 import 这里。
 */

import { AsyncLocalStorage } from "node:async_hooks";

import {
  installTurnStore,
  type TurnContext,
  type TurnStore,
} from "./observability";

/** HMR / 多份模块实例下必须共用一个 ALS，否则上下文会断在实例边界上。 */
declare global {
  // eslint-disable-next-line no-var
  var __loomTurnStore: AsyncLocalStorage<TurnContext> | undefined;
}

/**
 * 取（并注册）本进程的 turn 上下文存储。
 *
 * 幂等：重复调用只会把同一个 store 再装一次，`withTurnContext` 因此总能拿到它。
 */
export function ensureTurnStore(): TurnStore {
  if (!globalThis.__loomTurnStore) {
    globalThis.__loomTurnStore = new AsyncLocalStorage<TurnContext>();
  }
  installTurnStore(globalThis.__loomTurnStore);
  return globalThis.__loomTurnStore;
}
