import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { QueryProvider } from "@/components/providers/QueryProvider";
import { ThemeProvider } from "@/components/providers/ThemeProvider";
import { ExtensionsBootstrap } from "@/components/ExtensionsBootstrap";
import { AppearanceSync } from "@/components/theme/AppearanceSync";
import { MascotDock } from "@/components/mascot/MascotDock";
import { Toaster } from "@/components/ui/sonner";
import { getAppearanceCssFor } from "@/lib/preferences/server";
import { sessionUser } from "@/lib/session";

/*
 * Inter 可变字体（latin 子集，wght 100–900，48KB，方案 §2.3）：
 * 自托管而不是走 Google Fonts CDN——Loom 的部署形态是本地/自托管，
 * 外部字体请求会拖慢首屏且在内网直接失败。字体栈与中文回退见
 * tailwind.config.ts 的 fontFamily.sans 与 globals.css 的 body。
 */
const inter = localFont({
  src: "./fonts/inter-latin-var.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--font-inter",
});

export const metadata: Metadata = {
  title: "Loom · Weave any conversation into any interface",
  description:
    "Loom is an extensible, multi-LLM Chat platform with first-class rich block rendering, where conversations are woven into documents.",
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  /*
   * 用户色板 SSR 注入（块个性化定制方案 §12.3）：登录用户直读偏好，
   * 把覆写 CSS 在首次绘制之前写进 head——和下面明暗 bootstrap 脚本同一
   * 个理由：等客户端 hydrate 再换装，每次刷新都会"默认蓝闪一下"。
   * 匿名访问（登录页 / 发布页）与无偏好用户也注入——站点默认色板是玄墨
   * （2026-12-21 起，resolveAppearanceCss 缺省回落），不是默认表赭金。
   * 注入的 CSS 用 :not(...) 提权选择器，压过 Tailwind addBase 的默认表，
   * 与注入顺序无关；客户端实时换装由 <AppearanceSync> 接管同一个标签。
   */
  const user = await sessionUser();
  const userAppearanceCss = await getAppearanceCssFor(user?.id ?? null);

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {userAppearanceCss ? (
          <style id="loom-appearance" dangerouslySetInnerHTML={{ __html: userAppearanceCss }} />
        ) : null}
        {/*
          明暗防闪烁脚本由 next-themes 自注入（收编了 mode.ts 手写时代的
          首屏脚本，storageKey 仍是 loom-theme），必须赶在首次绘制之前同步
          执行。它改 <html> 的 class，服务端渲染结果与客户端 DOM 不同——
          suppressHydrationWarning 正是为此存在的，别删。
        */}
      </head>
      <body className={`${inter.variable} min-h-screen font-sans`}>
        {/* Query Provider 放在最外层：切换对话不重挂它，缓存才活得下来。
            ThemeProvider（next-themes）在其内：明暗模式三态 + 防闪烁。 */}
        <QueryProvider>
          <ThemeProvider>
            {/* 浏览器侧的扩展注册表初始化入口（服务端由 instrumentation.ts 负责） */}
            <ExtensionsBootstrap />
            {/* 偏好 → 色板覆写的客户端实时同步（SSR 注入的上游，见组件注释） */}
            <AppearanceSync />
            {children}
            {/* 鲁姆：客户端壳层组件，分享页 / 登录页自行收敛，见组件注释 */}
            <MascotDock />
            {/* 全局轻提示（sonner）：主题跟随 ThemeProvider，样式只吃 tokens */}
            <Toaster />
          </ThemeProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
