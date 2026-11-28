"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Square, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { mascotSend } from "@/lib/mascot/store";
import type { MessageImage } from "@/lib/extensions/types";
import {
  estimateImageBytes,
  MAX_IMAGES_PER_MESSAGE,
  MAX_IMAGE_BYTES,
} from "@/lib/chat/image-context";

/**
 * 底部输入栏：textarea + 发送/停止按钮 + 清空按钮。
 *
 *   - Enter 发送，Shift+Enter 换行（与主流 IM 一致）。
 *   - 流式生成中：发送按钮变成"停止"按钮（红色图标但走次要色，避免主题色滥用）。
 *   - **弹性高度**：随内容自动长高（带过渡动画），到上限（约 8 行）为止；
 *     超过后内部滚动，且滚动条只在那时才出现（globals.css 的 .chat-input-area）。
 *   - 输入受控，父组件拿到 sendMessage / stop / reset。
 *   - `draft`：外部注入的草稿（块的追问走这里，见 ChatPanel 注释）——
 *     到达时填进输入框**等用户确认**，不自动发送；草稿可带图片（画板「发给 AI」）。
 *   - **贴图**：剪贴板粘贴图片直接挂到待发送区（画板方案 §4.2，评审定案进 P0）；
 *     纯图片消息合法（可以不发一个字）。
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
  /** 待发送的图片：粘贴 / 草稿注入进来的，发送后清空。 */
  const [pendingImages, setPendingImages] = useState<MessageImage[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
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
    <div className="bar-surface border-t border-foreground/[0.08]">
      <div className="mx-auto w-full max-w-3xl px-4 py-3">
        {/* 待发送图片条：粘贴或画板草稿注入的图。低频元素，只在有图时占位。 */}
        {pendingImages.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {pendingImages.map((img, i) => (
              <div
                key={`${i}:${img.dataUrl.slice(-16)}`}
                className="group relative size-14 overflow-hidden rounded-lg border border-foreground/12 bg-card shadow-panel"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={img.dataUrl} alt={`附件图 ${i + 1}`} className="size-full object-cover" />
                <button
                  type="button"
                  title="移除这张图"
                  onClick={() => setPendingImages((prev) => prev.filter((_, j) => j !== i))}
                  className="absolute right-0.5 top-0.5 rounded-full bg-foreground/70 p-0.5 text-background opacity-0 transition group-hover:opacity-100 focus:opacity-100"
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
            {notice && <span className="text-xs text-muted-foreground">{notice}</span>}
          </div>
        )}
        <div className="flex items-end gap-2">
        <Button
          variant="ghost"
          size="icon"
          type="button"
          onClick={onReset}
          title="清空当前对话"
          className="text-muted-foreground hover:text-foreground"
        >
          <RotateCcw className="size-4" />
        </Button>
        <textarea
          ref={taRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onFocus={() => mascotSend("INPUT_FOCUS")}
          onBlur={() => mascotSend("INPUT_BLUR")}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={1}
          placeholder="发消息……（Enter 发送，Shift+Enter 换行，可粘贴图片）"
          disabled={disabled}
          className={`chat-input-area flex-1 resize-none overflow-y-auto rounded-xl border border-foreground/12 bg-card px-3 py-2.5 text-sm leading-relaxed text-foreground shadow-panel outline-none transition-[height,border-color] duration-150 ease-out placeholder:text-muted-foreground focus:border-primary/60 motion-reduce:transition-none ${
            scrollable ? "is-scrollable" : ""
          }`}
        />
        {isStreaming ? (
          <Button
            type="button"
            variant="outline"
            onClick={onStop}
            className="gap-2"
            title="停止生成"
          >
            <Square className="size-4 fill-current" />
            <span>停止</span>
          </Button>
        ) : (
          <Button
            type="button"
            onClick={submit}
            disabled={(!text.trim() && pendingImages.length === 0) || disabled}
            className="gap-2"
          >
            <span>发送</span>
            <ArrowRight className="size-4" />
          </Button>
        )}
        </div>
      </div>
    </div>
  );
}