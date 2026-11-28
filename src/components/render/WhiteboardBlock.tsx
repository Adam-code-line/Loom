"use client";

import nextDynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { useTheme } from "next-themes";

import type { WhiteboardBlockT } from "@/lib/chat/blocks-schema";
import type { MessageImage } from "@/lib/extensions/types";
import { useBlockContext } from "./block-context";

/**
 * 白板块渲染器（docs/画板方案.md §4.1 / §5）。
 *
 * 内核是 Excalidraw（MIT，docs/画板方案.md §3 的选型结论）。约束与取舍：
 *
 * 1. **重依赖只进按需 chunk**：Excalidraw 数百 KB，与 three 同款待遇——
 *    next/dynamic 边界放在本文件里，BlockScheduler 静态引的只是这层薄壳；
 *    首屏 bundle 零增量，`@excalidraw/excalidraw` 不允许出现在本文件之外的
 *    任何 import 里（jsdom 回归也 mock 这个模块名）。
 * 2. **事实源是 payload.elements**（Excalidraw 场景 JSON 字符串）。用户画的过程中
 *    防抖 800ms 写回消息原文（ctx.patch → block-patch 只换那段围栏），刷新/切页不丢；
 *    文档页 / 分享页 canPatch 为 false，自动只读（方案 §7.1）。
 * 3. **「发给 AI」走 ask 草稿**：画布导出 PNG data URL，与输入栏贴图共用同一条
 *    图片通道（方案 §4.2）。不直接发送——用户确认后才发，与块的追问同一哲学。
 */

/** Excalidraw 元素的本文件内最小描述：只关心协议层用到的字段。 */
interface SceneElement {
  isDeleted?: boolean;
  [key: string]: unknown;
}

const Excalidraw = nextDynamic(
  () => import("@excalidraw/excalidraw").then((m) => m.Excalidraw),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        载入画板…
      </div>
    ),
  },
);

/** 场景 JSON 字符串 → 元素数组；任何损坏都退化为空画板，不抛错（块协议哲学）。 */
export function parseWhiteboardElements(raw: string | undefined): SceneElement[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (el): el is SceneElement => typeof el === "object" && el !== null,
    );
  } catch {
    return [];
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("画布导出失败"));
    reader.readAsDataURL(blob);
  });
}

export function WhiteboardBlock({ block }: { block: WhiteboardBlockT }) {
  const ctx = useBlockContext();
  const { resolvedTheme } = useTheme();
  const editable = ctx.surface === "chat";

  // 本地场景状态：初始来自 payload，之后由画布 onChange 驱动。
  const [elements, setElements] = useState<SceneElement[]>(() =>
    parseWhiteboardElements(block.elements),
  );
  const elementsRef = useRef(elements);
  elementsRef.current = elements;
  const appStateRef = useRef<Record<string, unknown> | null>(null);

  /** 上一次写回 payload 的 JSON：防止"自己 patch 自己"的回写循环。 */
  const lastSavedRef = useRef<string>(block.elements ?? "[]");
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  const onSceneChange = useCallback(
    (nextElements: readonly SceneElement[], appState: unknown) => {
      appStateRef.current = appState as Record<string, unknown> | null;
      // 只留未删除的元素：scene 里 isDeleted 的墓碑不进 payload，白占体积。
      const live = nextElements.filter((el) => !el.isDeleted);
      setElements(live);

      if (!ctx.canPatch || !editable) return;
      const json = JSON.stringify(live);
      if (json === lastSavedRef.current) return;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        lastSavedRef.current = json;
        ctx.patch(block.id, { elements: json });
      }, 800);
    },
    [ctx, block.id, editable],
  );

  /** 画布 → PNG data URL（白底、留边），与输入栏贴图共用同一条图片通道。 */
  const sendToAI = useCallback(async () => {
    const live = elementsRef.current.filter((el) => !el.isDeleted);
    if (live.length === 0) return;
    const mod = await import("@excalidraw/excalidraw");
    const blob = await mod.exportToBlob({
      elements: live as never[],
      appState: {
        exportBackground: true,
        viewBackgroundColor: "#ffffff",
        ...(appStateRef.current ?? {}),
      } as never,
      files: null,
      mimeType: "image/png",
      exportPadding: 24,
    });
    const dataUrl = await blobToDataUrl(blob);
    const image: MessageImage = { mimeType: "image/png", dataUrl };
    // 不直接发送：塞进输入栏当草稿（可改字、可撤图），用户点发送才发。
    ctx.ask("我在画板上画了这个，帮我看看：", [image]);
  }, [ctx]);

  const hasContent = elements.length > 0;

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-foreground/10 bg-card shadow-panel">
      {block.invitation ? (
        <div className="border-b border-foreground/[0.06] bg-accent/40 px-4 py-2 text-sm text-foreground/80">
          {block.invitation}
        </div>
      ) : null}

      <div className="h-[420px] w-full">
        <Excalidraw
          initialData={{
            elements: parseWhiteboardElements(block.elements) as never[],
            appState: {
              viewBackgroundColor: "#ffffff",
              ...(resolvedTheme === "dark" ? { theme: "dark" } : {}),
            },
          }}
          onChange={onSceneChange}
          viewModeEnabled={!editable}
          // 收掉用不到的菜单动作：场景已经在消息里，导入导出 / 另存会造成
          // "画板在消息之外还有一份事实源"的错觉。
          UIOptions={{
            canvasActions: {
              loadScene: false,
              saveToActiveFile: false,
              export: false,
              saveAsImage: false,
              clearCanvas: false,
            },
          }}
        />
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-foreground/[0.06] px-3 py-2">
        <span className="text-xs text-muted-foreground">
          {editable
            ? hasContent
              ? "画的内容会自动保存到这条消息"
              : "用鼠标 / 触摸直接画，画完点「发给 AI」"
            : "只读画板（在对话里打开可编辑）"}
        </span>
        {editable && ctx.canAsk ? (
          <button
            type="button"
            onClick={() => void sendToAI()}
            disabled={!hasContent}
            title="把画板导出为图片放进输入框，确认后发送给 AI"
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-foreground/12 bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Send className="size-3" />
            发给 AI
          </button>
        ) : null}
      </div>
    </div>
  );
}
