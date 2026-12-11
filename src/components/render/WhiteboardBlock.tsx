"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Send } from "lucide-react";

import type { WhiteboardBlockT } from "@/lib/chat/blocks-schema";
import {
  parseWhiteboardElements,
  type SceneElement,
} from "@/lib/chat/whiteboard-scene";
import { useBlockContext } from "./block-context";
import { WhiteboardCanvas, exportWhiteboardPng } from "./WhiteboardCanvas";

/**
 * 白板块渲染器（docs/02-3D与世界块/画板方案.md §4.1 / §5）。
 *
 * 事实源是 payload.elements（Excalidraw 场景 JSON 字符串）：用户画的过程中
 * 防抖 800ms 写回消息原文（ctx.patch → block-patch 只换那段围栏），刷新/切页不丢；
 * 文档页 / 分享页 canPatch 为 false，自动只读（方案 §7.1）。
 *
 * 「发给 AI」走 ask 草稿：画布导出 PNG data URL，与输入栏贴图、手动打开的画板浮层
 * 共用同一条图片通道（方案 §4.2）。不直接发送——用户确认后才发，与块的追问同一哲学。
 * 画板内核在 WhiteboardCanvas（块与浮层共用，重依赖只进按需 chunk）。
 */

export function WhiteboardBlock({ block }: { block: WhiteboardBlockT }) {
  const ctx = useBlockContext();
  const editable = ctx.surface === "chat";

  // 本地场景状态：初始来自 payload，之后由画布 onChange 驱动。
  const [elements, setElements] = useState<SceneElement[]>(() =>
    parseWhiteboardElements(block.elements),
  );
  const elementsRef = useRef(elements);
  elementsRef.current = elements;
  const appStateRef = useRef<Record<string, unknown> | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  /** 上一次写回 payload 的 JSON：防止"自己 patch 自己"的回写循环。 */
  const lastSavedRef = useRef<string>(block.elements ?? "[]");
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Excalidraw 每次自身重渲染都会回调 onChange（见 WhiteboardCanvas 的模块级
  // 注释），所以这里必须天然收敛：**内容没变就不 setState、不排 patch**，
  // 否则 "onChange → setElements(新数组) → 重渲染 → onChange" 立刻成环
  // （React Maximum update depth exceeded，2026-11-28 旧对话页实测）。
  const liveJsonRef = useRef<string>(JSON.stringify(elements));
  // ctx 每次父级渲染都是新对象；经 ref 转接让 onChange 引用保持稳定，
  // 不给 Excalidraw 额外的重渲染理由。
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  const onSceneChange = useCallback(
    (
      nextElements: readonly SceneElement[],
      appState: Record<string, unknown>,
    ) => {
      appStateRef.current = appState;
      // 只留未删除的元素：scene 里 isDeleted 的墓碑不进 payload，白占体积。
      const live = nextElements.filter((el) => !el.isDeleted);
      const json = JSON.stringify(live);
      if (json !== liveJsonRef.current) {
        liveJsonRef.current = json;
        setElements(live);
      }

      const c = ctxRef.current;
      if (!c.canPatch || !editable) return;
      if (json === lastSavedRef.current) return;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        lastSavedRef.current = json;
        c.patch(block.id, { elements: json });
      }, 800);
    },
    [block.id, editable],
  );

  /** 画布 → PNG → 输入栏草稿（不直接发送，等用户确认）。 */
  const sendToAI = useCallback(async () => {
    const live = elementsRef.current.filter((el) => !el.isDeleted);
    if (live.length === 0) return;
    setSendError(null);
    try {
      const image = await exportWhiteboardPng(live, appStateRef.current);
      ctx.ask("我在画板上画了这个，帮我看看：", [image]);
    } catch {
      setSendError("导出图片失败，请再试一次");
    }
  }, [ctx]);

  const hasContent = elements.length > 0;

  // initialData 的挂载期快照：payload 变化（patch 回写）不重算——非受控画布
  // 换场景要靠 key 重挂载，这里 memo 只是为了 prop 引用稳定（防循环，见上）。
  const initialElements = useMemo(
    () => parseWhiteboardElements(block.elements),
    [block.elements],
  );

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-foreground/10 bg-card shadow-panel">
      {block.invitation ? (
        <div className="border-b border-foreground/[0.06] bg-accent/40 px-4 py-2 text-sm text-foreground/80">
          {block.invitation}
        </div>
      ) : null}

      <div className="h-[420px] w-full">
        <WhiteboardCanvas
          initialElements={initialElements}
          onChange={onSceneChange}
          readOnly={!editable}
        />
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-foreground/[0.06] px-3 py-2">
        <span className="text-xs text-muted-foreground">
          {sendError ??
            (editable
              ? hasContent
                ? "画的内容会自动保存到这条消息"
                : "用鼠标 / 触摸直接画，画完点「发给 AI」"
              : "只读画板（在对话里打开可编辑）")}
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
