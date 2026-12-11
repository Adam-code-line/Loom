"use client";

import { useEffect } from "react";
import dynamic from "next/dynamic";
import { QueryClientProvider } from "@tanstack/react-query";
import { persistQueryClient } from "@tanstack/react-query-persist-client";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { del, get, set } from "idb-keyval";

import {
  CACHE_BUSTER,
  CACHE_MAX_AGE,
  CACHE_STORAGE_KEY,
  getQueryClient,
} from "@/lib/query-client";

/**
 * devtools 只在开发环境加载。
 *
 * 用 dynamic + ssr:false 而不是静态 import：这样生产构建里它只是一个
 * 不会被执行到的独立 chunk（条件为 false 时不渲染、也就不会下载），
 * 不会进主 bundle。
 */
const ReactQueryDevtools = dynamic(() =>
  import("@tanstack/react-query-devtools").then((m) => ({
    default: m.ReactQueryDevtools,
  })),
{
  ssr: false,
});

/**
 * Query 的客户端 Provider。
 *
 * 放在 RootLayout 而不是页面里：切换对话是同一个路由的参数变化，
 * Provider 挂在这里才不会跟着重挂，缓存也就跟着活下来——
 * 这正是方案要解决的事（见 docs/05-对话与Agent/对话缓存方案.md §3.1）。
 */
export function QueryProvider({ children }: { children: React.ReactNode }) {
  // 浏览器里是单例（getQueryClient 内部区分环境）。
  const queryClient = getQueryClient();

  /**
   * 把 cache 持久化到 IndexedDB。
   *
   * 为什么不用官方器的 `<PersistQueryClientProvider>`：它在恢复完成前会挂起
   * 整个子树（有 isRestoring 状态），SSR 首屏会因此白一下。而首屏本来就有
   * 服务端预取的数据，没必要等磁盘——所以用 `persistQueryClient()` 手动起，
   * 恢复是异步的，页面先用 SSR 的数据渲染，恢复完再合并。
   *
   * 合并时不会覆盖更新的数据：hydrate 会比较 dataUpdatedAt，服务端刚查库的
   * 那份比磁盘里的新，所以磁盘里的旧数据进不来。
   *
   * 它的实际用处是"内存 cache 没了"的情况——刷新、重开浏览器，以及
   * **SPA 内切换时断网**（页面已经加载，但新的 fetch 打不出去，这时还能
   * 从磁盘里读出历史）。刷新本身有 SSR 预取兜底，这里真正补的是后两种。
   */
  useEffect(() => {
    // IndexedDB 是异步的，所以必须用 async 版 persister（同步那个是给
    // localStorage 用的）。
    const persister = createAsyncStoragePersister({
      key: CACHE_STORAGE_KEY,
      storage: {
        getItem: (key) => get(key),
        setItem: (key, value) => set(key, value),
        removeItem: (key) => del(key),
      },
    });

    const [unsubscribe] = persistQueryClient({
      queryClient,
      persister,
      maxAge: CACHE_MAX_AGE,
      buster: CACHE_BUSTER,
    });

    return unsubscribe;
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      {process.env.NODE_ENV === "development" &&
      process.env.NEXT_PUBLIC_QUERY_DEVTOOLS === "1" ? (
        <ReactQueryDevtools initialIsOpen={false} />
      ) : null}
    </QueryClientProvider>
  );
}
