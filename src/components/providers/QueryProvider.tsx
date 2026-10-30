"use client";

import dynamic from "next/dynamic";
import { QueryClientProvider } from "@tanstack/react-query";

import { getQueryClient } from "@/lib/query-client";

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
 * 这正是方案要解决的事（见 docs/对话缓存方案.md §3.1）。
 */
export function QueryProvider({ children }: { children: React.ReactNode }) {
  // 浏览器里是单例（getQueryClient 内部区分环境）。
  const queryClient = getQueryClient();

  return (
    <QueryClientProvider client={queryClient}>
      {children}
      {process.env.NODE_ENV === "development" ? (
        <ReactQueryDevtools initialIsOpen={false} />
      ) : null}
    </QueryClientProvider>
  );
}
