"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Square, RotateCcw, X, PenLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WhiteboardOverlay } from "./WhiteboardOverlay";
import { mascotSend } from "@/lib/mascot/store";
import type { MessageImage } from "@/lib/extensions/types";
import {
  estimateImageBytes,
  MAX_IMAGES_PER_MESSAGE,
  MAX_IMAGE_BYTES,
} from "@/lib/chat/image-context";
import {
  insertTextInto,
  subscribeInputInject,
} from "@/lib/chat/input-inject";

/**
 * 底部输入栏：**一体化 composer**（不再套浅灰横条）。
 *
 *   - 附件区、清空 / 画板按钮、textarea、发送按钮全在同一张圆角卡片里，
 *     边框、底色、焦点态由卡片统一承担；底栏本身透明，直接坐在页面背景上。
 *   - Enter 发送，Shift+Enter 换行（与主流 IM 一致）。
 *   - 流式生成中：发送按钮变成"停止"按钮（红色图标但走次要色，避免主题色滥用）。
 *   - **弹性高度**：随内容自动长高（带过渡动画），到上限（约 8 行）为止；
 *     超过后内部滚动，且滚动条只在那时才出现（globals.css 的 .chat-input-area）。
 *   - 输入受控，父组件拿到 sendMessage / stop / reset。
 *   - `draft`：外部注入的草稿（块的追问走这里，见 ChatPanel 注释）——
 *     到达时填进输入框**等用户确认**，不自动发送；草稿可带图片（画板「发给 AI」）。
 *   - **贴图**：剪贴板粘贴图片直接挂到待发送区（画板方案 §4.2，评审定案进 P0）；
 *     纯图片消息合法（可以不发一个字）。
 *   - **画板入口**：左侧画笔按钮随时打开画板浮层（方案 §4.5），不必等 AI 递块；
 *     浮层导出 PNG 后同样只放进待发送区，发送权仍在用户手里。
 */

/** 弹性上限：约 8 行（text-sm relaxed），超出后内部滚动。 */
const MAX_INPUT_HEIGHT = 192;

/** 文件 → MessageImage（data URL）。读失败返回 null，调用方静默丢弃。 */
function fileToImage(file: File): Promise<MessageImage | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(
        typeof reader.result === "string"
          ? { mimeType: file.type || "image/png", dataUrl: reader.result }
          : null,
      );
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

export function InputBar({
  disabled,
  isStreaming,
  onSend,
  onStop,
  onReset,
  draft,
}: {
  disabled?: boolean;
  isStreaming: boolean;
  onSend: (text: string, images?: MessageImage[]) => void;
  onStop: () => void;
  onReset: () => void;
  /** 块追问注入的草稿；nonce 变化即注入一次（同文案重复点击也能生效）。 */
  draft?: { text: string; images?: MessageImage[]; nonce: number };
}) {
  const [text, setText] = useState("");
  /** 待发送的图片：粘贴 / 草稿注入 / 画板浮层导出，发送后清空。 */
  const [pendingImages, setPendingImages] = useState<MessageImage[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  /** 手动打开的画板浮层（画板方案 §4.5）。 */
  const [showWhiteboard, setShowWhiteboard] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  /** 内容是否已经顶到弹性上限（该内部滚动了）——滚动条只在此时出现。 */
  const [scrollable, setScrollable] = useState(false);

  // 每次流式状态切换后自动聚焦，方便连续追问。
  useEffect(() => {
    if (!isStreaming) taRef.current?.focus();
  }, [isStreaming]);

  // 弹性量高：先放开到 auto 拿内容的真实高度，再收在弹性上限内。
  // 高度变化走 CSS transition（150ms）——长高/收回都是动画而不是跳变。
  // 超过上限才算"可滚动"，滚动条由 is-scrollable 类放出来。
  const resize = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    const target = Math.min(ta.scrollHeight, MAX_INPUT_HEIGHT);
    ta.style.height = `${target}px`;
    setScrollable(ta.scrollHeight > target + 1);
  }, []);

  useEffect(() => {
    resize();
  }, [text, resize]);

  // 块追问到达：填入输入框而非发送。用户已经打了字就追加（换行隔开），
  // 不覆盖——草稿是替用户拟好的话，不是抢走正在写的话。
  // 草稿带的图片（画板快照）直接进入待发送区（覆盖而非追加：一张画板一个快照）。
  useEffect(() => {
    if (!draft) return;
    setText((prev) => {
      const base = prev.trim();
      return base ? `${base}\n\n${draft.text}` : draft.text;
    });
    if (draft.images && draft.images.length > 0) {
      setPendingImages(draft.images);
    }
    taRef.current?.focus();
  }, [draft]);

  // 文档侧栏等的「引用」注入（不在 ChatStream 子树的组件走事件总线，
  // 见 input-inject.ts）：填进输入框等用户确认，不自动发送。
  useEffect(() => {
    const unsubscribe = subscribeInputInject((inject) => {
      setText((prev) => {
        const base = prev.trim();
        return base ? `${base}\n\n${inject.text}` : inject.text;
      });
      taRef.current?.focus();
    });
    return unsubscribe;
  }, []);

  /** 拖放：接收 text/plain（文档侧栏拖拽的块原文），插到光标处。 */
  const onDragOverText = useCallback(
    (e: React.DragEvent<HTMLTextAreaElement>) => {
      if (e.dataTransfer.types.includes("text/plain")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }
    },
    [],
  );

  const onDropText = useCallback(
    (e: React.DragEvent<HTMLTextAreaElement>) => {
      const dropped = e.dataTransfer.getData("text/plain");
      if (!dropped) return;
      e.preventDefault();
      const ta = e.currentTarget;
      const caret = ta.selectionStart ?? ta.value.length;
      setText((prev) => insertTextInto(prev, dropped, caret).value);
      taRef.current?.focus();
    },
    [],
  );

  /** 把新图片挂进待发送区；超限的丢弃并给一句提示。 */
  const addImages = useCallback((incoming: MessageImage[]) => {
    if (incoming.length === 0) return;
    setPendingImages((prev) => {
      const room = MAX_IMAGES_PER_MESSAGE - prev.length;
      if (room <= 0) {
        setNotice(`最多附 ${MAX_IMAGES_PER_MESSAGE} 张图片`);
        return prev;
      }
      const accepted = incoming.slice(0, room).filter((img) => {
        if (estimateImageBytes(img.dataUrl) <= MAX_IMAGE_BYTES) return true;
        setNotice("有图片超过 2MB，已忽略");
        return false;
      });
      return [...prev, ...accepted];
    });
  }, []);

  // 剪贴板粘贴：截图（Ctrl+V）直接进待发送区，与画板共用同一条图片通道。
  const onPaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) =>
        f.type.startsWith("image/"),
      );
      if (files.length === 0) return;
      e.preventDefault();
      void Promise.all(files.map(fileToImage)).then((images) => {
        addImages(images.filter((img): img is MessageImage => img !== null));
      });
    },
    [addImages],
  );

  function submit() {
    const trimmed = text.trim();
    if ((!trimmed && pendingImages.length === 0) || isStreaming) return;
    onSend(trimmed, pendingImages.length > 0 ? pendingImages : undefined);
    setText("");
    setPendingImages([]);
    setNotice(null);
  }

  return (
    <>
      {/*
        底栏透明：不再套一层浅灰横条（用户反馈：框条里的图片和按钮太零散）。
        现在只有一张一体化 composer 卡片——附件区、清空/画板、输入框、发送
        全在卡片内部，边框与焦点态也由卡片统一承担。
      */}
      <div className="px-3 pb-4 pt-2 sm:px-4">
        <div
          data-testid="input-composer"
          className="mx-auto flex w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-foreground/12 bg-card shadow-panel transition-colors focus-within:border-primary/50"
        >
          {/* 附件区：图片在卡片内部、输入行上方，一条细线与正文分开；
              不再是"挂在外层框条上的零散方块"。右侧一句小字说清附了几张。 */}
          {(pendingImages.length > 0 || notice) && (
            <div className="flex flex-wrap items-center gap-2 border-b border-foreground/[0.06] px-3 py-2.5">
              {pendingImages.map((img, i) => (
                <div
                  key={`${i}:${img.dataUrl.slice(-16)}`}
                  className="group relative size-12 shrink-0 overflow-hidden rounded-xl border border-foreground/10 bg-muted shadow-panel"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={img.dataUrl} alt={`附件图 ${i + 1}`} className="size-full object-cover" />
                  <button
                    type="button"
                    title="移除这张图"
                    onClick={() => setPendingImages((prev) => prev.filter((_, j) => j !== i))}
                    className="absolute right-0.5 top-0.5 inline-flex size-4 items-center justify-center rounded-full border border-foreground/10 bg-card text-foreground/70 shadow-panel transition hover:text-foreground"
                  >
                    <X className="size-2.5" />
                  </button>
                </div>
              ))}
              <span className="text-xs text-muted-foreground">
                {notice ?? `已附 ${pendingImages.length} 张图片`}
              </span>
            </div>
          )}

          <div className="flex items-end gap-1 px-2 py-2">
            <Button
              variant="ghost"
              size="icon"
              type="button"
              onClick={onReset}
              title="清空当前对话"
              className="size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
            >
              <RotateCcw className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              type="button"
              onClick={() => setShowWhiteboard(true)}
              title="打开画板（画草图发给 AI）"
              className="size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
            >
              <PenLine className="size-4" />
            </Button>
            <textarea
              ref={taRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onPaste={onPaste}
              onDragOver={onDragOverText}
              onDrop={onDropText}
              onFocus={() => mascotSend("INPUT_FOCUS")}
              onBlur={() => mascotSend("INPUT_BLUR")}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              rows={1}
              placeholder="发消息……（Enter 发送，Shift+Enter 换行，可贴图或点画板按钮）"
              disabled={disabled}
              className={`chat-input-area min-h-[36px] flex-1 resize-none overflow-y-auto border-0 bg-transparent px-1.5 py-2 text-sm leading-relaxed text-foreground outline-none transition-[height] duration-150 ease-out placeholder:text-muted-foreground focus:outline-none motion-reduce:transition-none ${
                scrollable ? "is-scrollable" : ""
              }`}
            />
            {isStreaming ? (
              <Button
                type="button"
                variant="outline"
                onClick={onStop}
                title="停止生成"
                className="h-9 shrink-0 gap-2 rounded-xl px-3"
              >
                <Square className="size-4 fill-current" />
                <span>停止</span>
              </Button>
            ) : (
              <Button
                type="button"
                onClick={submit}
                disabled={(!text.trim() && pendingImages.length === 0) || disabled}
                className="h-9 shrink-0 gap-2 rounded-xl px-3"
              >
                <span>发送</span>
                <ArrowRight className="size-4" />
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* 浮层用 portal 挂到 body：祖先一旦带 transform/filter/backdrop-filter，
          fixed 会被困在那一小条里；挂 body 还能避开被 overflow 裁切。 */}
      {showWhiteboard && (
        <WhiteboardOverlay
          onClose={() => setShowWhiteboard(false)}
          onSendImage={(image) => {
            addImages([image]);
            // 不抢用户已经打的字；空输入框时替他拟一句，纯图也允许直接发。
            setText((prev) => (prev.trim() ? prev : "帮我看看我画的这个："));
            setShowWhiteboard(false);
            taRef.current?.focus();
          }}
        />
      )}
    </>
  );
}