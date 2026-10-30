import type { Metadata } from "next";
import "./globals.css";
import { QueryProvider } from "@/components/providers/QueryProvider";
import { ExtensionsBootstrap } from "@/components/ExtensionsBootstrap";
import { THEME_BOOTSTRAP_SCRIPT } from "@/lib/theme/mode";

export const metadata: Metadata = {
  title: "Loom · Weave any conversation into any interface",
  description:
    "Loom is an extensible, multi-LLM Chat platform with first-class rich block rendering and generative UI artifacts.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/*
          决定明暗的那段脚本，**必须在首次绘制之前同步执行**。

          放在 React 里做就来不及了：等组件挂载、hydrate 完之后再决定，用户会
          先看到一帧浅色再跳成深色（深色用户每次刷新都闪一下）。它只做一件事：
          读存储 → 给 <html> 挂 dark 类。逻辑与 lib/theme/mode.ts 保持一致。

          它改了 <html> 的 class，所以服务端渲染结果与客户端 DOM 不同——
          上面那个 suppressHydrationWarning 正是为此存在的，别删。
        */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
      </head>
      <body className="min-h-screen font-sans">
        {/* Query Provider 放在最外层：切换对话不重挂它，缓存才活得下来。 */}
        <QueryProvider>
          {/* 浏览器侧的扩展注册表初始化入口（服务端由 instrumentation.ts 负责） */}
          <ExtensionsBootstrap />
          {children}
        </QueryProvider>
      </body>
    </html>
  );
}
