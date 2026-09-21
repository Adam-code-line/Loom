import type { Metadata } from "next";
import "./globals.css";
import { ExtensionsBootstrap } from "@/components/ExtensionsBootstrap";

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
      <body className="min-h-screen font-sans">
        {/* 浏览器侧的扩展注册表初始化入口（服务端由 instrumentation.ts 负责） */}
        <ExtensionsBootstrap />
        {children}
      </body>
    </html>
  );
}
