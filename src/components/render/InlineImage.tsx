"use client";

import { useState } from "react";
import { X } from "lucide-react";

import { Dialog, DialogContent } from "@/components/ui/dialog";

/**
 * 文档里的「用户附图」：默认一张小缩略图，点开看原图。
 *
 * 这些图是定稿时写进 `Document.content` 的 data URL（见 lib/documents/images.ts），
 * 与对话输入栏的待发送小图同一套视觉语言：多图并排不占版面，但随时能放大。
 * 灯箱用 Radix Dialog（portal 挂 body）——文档正文可能带 transform / overflow，
 * fixed 挂在里面会被裁切；与 WhiteboardOverlay 同一条规矩。
 * Esc / 点遮罩 / 焦点陷阱 / 滚动锁由原语提供，这里只负责外观。
 *
 * 每张图各自管自己的开关：不引入跨 markdown 块的 context，点到哪张看哪张。
 */
export function InlineImage({ src, alt }: { src: string; alt?: string }) {
  const [open, setOpen] = useState(false);
  const label = alt?.trim() || "用户附图";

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

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          hideClose
          aria-label={`图片预览：${label}`}
          overlayClassName="bg-scrim/80 backdrop-blur-[1px]"
          className="max-w-none border-0 bg-transparent p-0 shadow-none"
        >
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
        </DialogContent>
      </Dialog>
    </>
  );
}
