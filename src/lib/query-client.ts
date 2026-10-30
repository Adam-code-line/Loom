import { QueryClient } from "@tanstack/react-query";

/**
 * QueryClient 工厂。
 *
 * **服务端必须每次请求新建一个。**
 *
 * 这是 TanStack Query 做 SSR 时最容易踩的坑：如果按写客户端的习惯把
 * QueryClient 做成模块级单例，那么在 Node 里它会被**所有请求共享**——
 * 用户 A 预取的数据会被用户 B 的请求读到。本项目目前是单用户本地应用，
 * 但同一个进程服务多个请求这件事本身不变，所以一律走工厂函数。
 *
 * 浏览器里才用单例：否则每次渲染都新建，缓存就永远都是空的。
 */

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // 5 分钟内视为新鲜：切换对话直接命中缓存，不发请求。
        // 这个值直接决定方案的目标行为（§13.1），调它时用 devtools 看状态标签。
        staleTime: 5 * 60 * 1000,

        // 不活跃的数据在内存里保留多久。默认 5 分钟，这里放宽到 30 分钟，
        // 让"切走的对话"在一段时间内切回来仍然命中。
        gcTime: 30 * 60 * 1000,

        // 切回窗口时不要重拉：对话数据只在保存/删除时才需要失效，
        // 焦点重拉会带来大量无意义的请求。
        refetchOnWindowFocus: false,

        retry: 1,
      },
    },
  });
}

let browserQueryClient: QueryClient | undefined;

/**
 * 取当前环境该用的 QueryClient：
 *   - 服务端（每个请求）→ 新建
 *   - 浏览器（整个会话）→ 单例
 */
export function getQueryClient(): QueryClient {
  if (typeof window === "undefined") return makeQueryClient();
  browserQueryClient ??= makeQueryClient();
  return browserQueryClient;
}
