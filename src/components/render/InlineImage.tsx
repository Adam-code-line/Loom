"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

/**
 * 文档里的「用户附图」：默认一张小缩略图，点开看原图。
 *
 * 这些图是定稿时写进 `Document.content` 的 data URL（见 lib/documents/images.ts），
 * 与对话输入栏的待发送小图同一套视觉语言：多图并排不占版面，但随时能放大。
 * 灯箱用 portal 挂 body——文档正文可能带 transform / overflow，fixed 挂在里面
 * 会被裁切；与 WhiteboardOverlay 同一条规矩。
 *
 * 每张图各自管自己的开关：不引入跨 markdown 块的 context，点到哪张看哪张。
 * 灯箱关闭时不渲染 portal，SSR（分享页是服务端渲染）不会碰到 document。
 */
export function InlineImage({ src, alt }: { src: string; alt?: string }) {
  const [open, setOpen] = useState(false);
  const label = alt?.trim() || "用户附图";

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={`查看原图：${label}`}
        aria-label={`查看原图：${label}`}
        className="m-0.5 inline-flex size-16 shrink-0 cursor-pointer overflow-hidden rounded-xl border border-foreground/12 bg-muted align-middle shadow-panel transition hover:ring-2 hover:ring-primary/40"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={label} loading="lazy" className="size-full object-cover" />
      </button>

      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`图片预览：${label}`}
              className="fixed inset-0 z-50 flex items-center justify-center p-4"
            >
              {/* 遮罩单独一层按钮：点图外的任何地方都关闭。 */}
              <button
                type="button"
                aria-label="关闭图片预览"
                onClick={() => setOpen(false)}
                className="absolute inset-0 size-full cursor-default bg-black/75"
              />
              <div className="relative flex max-h-full max-w-full items-center justify-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={src}
                  alt={label}
                  className="max-h-[88vh] max-w-[88vw] rounded-lg object-contain shadow-panel-lg"
                />
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  title="关闭（Esc）"
                  aria-label="关闭图片预览"
                  className="absolute -right-2 -top-2 inline-flex size-8 items-center justify-center rounded-full border border-foreground/10 bg-card text-foreground shadow-panel-lg transition hover:bg-foreground/[0.06]"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
