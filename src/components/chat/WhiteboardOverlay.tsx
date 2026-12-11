"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, PenLine, Send, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { WhiteboardCanvas, exportWhiteboardPng } from "@/components/render/WhiteboardCanvas";
import type { MessageImage } from "@/lib/extensions/types";
import {
  clearWhiteboardDraft,
  loadWhiteboardDraft,
  parseWhiteboardElements,
  saveWhiteboardDraft,
  type SceneElement,
} from "@/lib/chat/whiteboard-scene";

/**
 * 手动打开的画板浮层（docs/02-3D与世界块/画板方案.md §4.5）。
 *
 * 与"AI 递的画板块"是**同一块画板的两个入口**：输入栏左侧的画笔按钮随时能开，
 * 不必等 AI 觉得该画了。两条入口共用 WhiteboardCanvas 内核与消息图片通道。
 *
 * 三条约定：
 * 1. **用 portal 挂到 body**：祖先一旦带 transform / filter / backdrop-filter
 *    （输入栏历史上就带），就会创建 containing block，fixed 浮层挂在内部会被
 *    困在底栏那一小条里，还可能被 overflow 裁切；挂 body 一劳永逸；
 * 2. **浮层不是消息**：画到一半的内容落 localStorage 草稿，关掉/刷新都不丢；
 *    「发给 AI」后清草稿。它不写进对话，直到用户主动发送；
 * 3. **仍然不直接发送**：导出 PNG 后交给 InputBar 的待发送区（可撤图、可改字），
 *    点发送才进对话——与块追问同一哲学。
 */

export function WhiteboardOverlay({
  onClose,
  onSendImage,
}: {
  onClose: () => void;
  /** 导出好的 PNG 交给输入栏（不直接发消息）。 */
  onSendImage: (image: MessageImage) => void;
}) {
  // 挂载时读一次草稿；之后画布是非受控的，改动不再回写这个 state。
  // 「清空画布」会把它设成 [] 并换 key 重挂载（否则重挂载又带回旧草稿）。
  const [initialElements, setInitialElements] = useState<SceneElement[]>(() =>
    parseWhiteboardElements(loadWhiteboardDraft()),
  );
  const [canvasKey, setCanvasKey] = useState(0);
  const [hasContent, setHasContent] = useState(initialElements.length > 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const elementsRef = useRef<SceneElement[]>(initialElements);
  const appStateRef = useRef<Record<string, unknown> | null>(null);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ESC 关闭 + 背景滚动锁定（浮层是模态的）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    };
  }, [onClose]);

  // 内容守卫：Excalidraw 每次自身重渲染都会回调 onChange（见 WhiteboardCanvas
  // 的模块级注释），内容没变就整体短路，不 setState、不重排草稿防抖。
  const liveJsonRef = useRef<string>(JSON.stringify(initialElements));

  const onSceneChange = useCallback(
    (nextElements: readonly SceneElement[], appState: Record<string, unknown>) => {
      appStateRef.current = appState;
      const live = nextElements.filter((el) => !el.isDeleted);
      elementsRef.current = live;
      const json = JSON.stringify(live);
      if (json === liveJsonRef.current) return;
      liveJsonRef.current = json;
      setHasContent(live.length > 0);
      // 草稿防抖：画的过程中每帧都写 localStorage 太吵，500ms 足够兜住关窗。
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(() => {
        saveWhiteboardDraft(json);
      }, 500);
    },
    [],
  );

  const handleClear = useCallback(() => {
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    clearWhiteboardDraft();
    elementsRef.current = [];
    liveJsonRef.current = "[]";
    setInitialElements([]);
    setHasContent(false);
    setError(null);
    // Excalidraw 非受控：换 key 重挂载，才能真的把画布清空。
    setCanvasKey((k) => k + 1);
  }, []);

  const handleSend = useCallback(async () => {
    const live = elementsRef.current.filter((el) => !el.isDeleted);
    if (live.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const image = await exportWhiteboardPng(live, appStateRef.current);
      onSendImage(image);
      clearWhiteboardDraft();
      onClose();
    } catch {
      setError("导出图片失败，请再试一次");
    } finally {
      setBusy(false);
    }
  }, [busy, onSendImage, onClose]);

  // SSR 不渲染浮层（按钮点击后才有）；hooks 全部跑完再 guard。
  if (typeof document === "undefined") return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 print:hidden">
      <button
        type="button"
        aria-label="关闭画板"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-foreground/20 backdrop-blur-[1px]"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="画板"
        className="relative flex h-[min(86vh,760px)] w-[min(96vw,1120px)] flex-col overflow-hidden rounded-2xl border border-foreground/10 bg-card shadow-panel-lg"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-foreground/[0.07] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <PenLine className="size-4 shrink-0 text-muted-foreground" />
            <span className="text-sm font-medium text-foreground">画板</span>
            <span className="hidden truncate text-xs text-muted-foreground sm:inline">
              随手画草图，点「发给 AI」把图放进输入框，确认后发送
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon"
            type="button"
            onClick={onClose}
            title="关闭（Esc）"
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" />
          </Button>
        </div>

        <div className="relative min-h-0 flex-1">
          <WhiteboardCanvas
            key={canvasKey}
            initialElements={initialElements}
            onChange={onSceneChange}
          />
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-foreground/[0.07] px-4 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleClear}
              disabled={!hasContent || busy}
              title="清空当前画布"
              className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Trash2 className="size-3" />
              清空画布
            </button>
            {error && <span className="text-xs text-destructive">{error}</span>}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" type="button" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button
              type="button"
              onClick={() => void handleSend()}
              disabled={!hasContent || busy}
              title="导出为图片放进输入框，确认后发送给 AI"
              className="gap-2"
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
              发给 AI
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
