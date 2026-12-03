"use client";

import { Toaster as SonnerToaster } from "sonner";

import { useTheme } from "@/lib/hooks/use-theme";

/**
 * 全局轻提示（方案 §6：sonner 收编）。
 *
 * 只做主题接线与 token 样式：toast 浮在右下角（移动端底部），
 * 颜色全部从 tokens 派生（popover 卡片 + 前景色文字）。
 * 动作按钮走 --primary（"撤销"这类可恢复操作是主操作）。
 *
 * 挂在 root layout 的 ThemeProvider 内（见 layout.tsx）。
 * 用法：`import { toast } from "sonner"`，任何客户端组件可直接调。
 */
export function Toaster() {
  const { resolved } = useTheme();

  return (
    <SonnerToaster
      theme={resolved === "dark" ? "dark" : "light"}
      position="bottom-right"
      offset={16}
      toastOptions={{
        classNames: {
          toast:
            "rounded-xl border border-foreground/10 bg-popover text-popover-foreground shadow-panel-lg text-xs",
          title: "text-xs font-medium",
          description: "text-xs text-muted-foreground",
          actionButton: "bg-primary text-primary-foreground text-xs rounded-md",
          cancelButton: "bg-muted text-muted-foreground text-xs rounded-md",
          closeButton: "border-foreground/10 bg-popover text-muted-foreground",
          error: "text-destructive",
        },
      }}
    />
  );
}
