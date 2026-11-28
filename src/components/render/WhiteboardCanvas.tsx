"use client";

import nextDynamic from "next/dynamic";
import { useCallback, useMemo } from "react";
import { Loader2 } from "lucide-react";
import { useTheme } from "next-themes";

import type { MessageImage } from "@/lib/extensions/types";
import type { SceneElement } from "@/lib/chat/whiteboard-scene";
import { WHITEBOARD_CANVAS_BG } from "@/lib/theme/tokens";

/**
 * 画板内核：**对话里的画板块**与**手动打开的画板浮层**共用这一层。
 *
 * 硬规矩：`@excalidraw/excalidraw` 的 JS 与样式只允许出现在本文件的懒加载子层
 * `WhiteboardCore.tsx`（中文界面 + 无外链主菜单也在那一层做）。
 * Excalidraw 数百 KB，与 three 同款待遇——next/dynamic 边界放在这里，
 * 静态引用方拿到的只是这层薄壳，首屏 bundle 零增量。
 * 导出 PNG 用下方的动态 import，与装载层命中同一 chunk，不产生第二份依赖。
 *
 * Excalidraw 是**非受控**组件：`initialData` 只在挂载时生效。调用方若要换场景
 * （清空画布 / 重新打开草稿），给它换 `key` 强制重挂载，而不是改 initialElements。
 */

const Excalidraw = nextDynamic(() => import("./WhiteboardCore"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
      载入画板…
    </div>
  ),
});

// ⚠️ 0.18.1 的 Excalidraw 在 componentDidUpdate 里**无条件回调 props.onChange**
// （dist/dev/index.js: "if (!this.state.isLoading) this.props.onChange?.(…)"）。
// 所以传给它的 props 必须引用稳定：任何一次父级重渲染若带来新对象（initialData /
// UIOptions 字面量），App 就重渲染 → onChange 又被调 → 调用方 setState → 再渲染
// → 死循环（React "Maximum update depth exceeded"，2026-11-28 在含画板块的旧
// 对话页实测）。initialData 本来就只在挂载时生效（非受控），定格成常量正合适；
// UIOptions 没有运行期变化的理由，直接提到模块级。
const WHITEBOARD_UI_OPTIONS = {
  canvasActions: {
    loadScene: false,
    saveToActiveFile: false,
    export: false,
    saveAsImage: false,
    clearCanvas: true,
    toggleTheme: true,
  },
} as const;

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("画布导出失败"));
    reader.readAsDataURL(blob);
  });
}

/**
 * 画布元素 → PNG data URL（白底、留边）。
 * 块渲染器与浮层都调它，导出的图走同一条消息图片通道（画板方案 §4.2）。
 */
export async function exportWhiteboardPng(
  elements: readonly SceneElement[],
  appState: Record<string, unknown> | null,
): Promise<MessageImage> {
  const mod = await import("@excalidraw/excalidraw");
  const blob = await mod.exportToBlob({
    elements: elements.filter((el) => !el.isDeleted) as never[],
    appState: {
      ...(appState ?? {}),
      exportBackground: true,
      viewBackgroundColor: WHITEBOARD_CANVAS_BG,
    } as never,
    files: null,
    mimeType: "image/png",
    exportPadding: 24,
  });
  const dataUrl = await blobToDataUrl(blob);
  if (!dataUrl) throw new Error("画布导出失败");
  return { mimeType: "image/png", dataUrl };
}

export function WhiteboardCanvas({
  initialElements = [],
  onChange,
  readOnly = false,
}: {
  /** 挂载时的初始场景；之后变化不生效（非受控），换场景请换 key。 */
  initialElements?: SceneElement[];
  onChange?: (
    elements: readonly SceneElement[],
    appState: Record<string, unknown>,
  ) => void;
  readOnly?: boolean;
}) {
  const { resolvedTheme } = useTheme();

  // initialData 只在挂载时被消费（非受控），定格为挂载期常量：props 引用稳定，
  // 父级重渲染不会让 Excalidraw 跟着重渲染（见上方模块级注释的循环机理）。
  const initialData = useMemo(
    () => ({
      elements: initialElements as never[],
      appState: {
        viewBackgroundColor: WHITEBOARD_CANVAS_BG,
        ...(resolvedTheme === "dark" ? { theme: "dark" as const } : {}),
      },
    }),
    // 只取挂载时的场景与主题——这正是非受控 initialData 的语义。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const handleChange = useCallback(
    (elements: readonly SceneElement[], appState: unknown) => {
      onChange?.(elements, (appState ?? {}) as Record<string, unknown>);
    },
    [onChange],
  );

  return (
    <Excalidraw
      initialData={initialData}
      onChange={handleChange}
      viewModeEnabled={readOnly}
      // 只关"文件"类动作：场景的事实源是消息原文 / 浮层草稿，留着导入导出
      // 会让用户以为画板之外还有一份独立文件。深色模式 / 清空画布是纯本地
      // 功能，显式打开——UIOptions 决定对应 DefaultItems 是否渲染（关掉就 null）。
      // 菜单切主题只在当前画板会话内有效，重开仍按站内主题初始化（非受控）。
      UIOptions={WHITEBOARD_UI_OPTIONS}
    />
  );
}
