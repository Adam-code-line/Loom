"use client";

import { useEffect } from "react";
import { MessageSquare } from "lucide-react";

import type { DomSelectionTarget } from "./useDomSelectionComment";

/**
 * 选中一段正文后浮出的「评论」按钮（C1）。
 *
 * 定位用 `position: fixed` + 选区末端矩形：选区本身会随滚动失效，
 * 所以滚动 / 缩放时直接收起——用户重新选区比"按旧坐标猜"可靠。
 */
export function SelectionCommentButton({
  target,
  onPick,
  onDismiss,
}: {
  target: DomSelectionTarget | null;
  onPick: (target: DomSelectionTarget) => void;
  onDismiss: () => void;
}) {
  useEffect(() => {
    if (!target) return;
    const close = () => onDismiss();
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [target, onDismiss]);

  if (!target) return null;

  const width = 74;
  const left = Math.min(
    Math.max(8, target.rect.left + target.rect.width / 2 - width / 2),
    Math.max(8, window.innerWidth - width - 8),
  );
  const top = Math.min(target.rect.top + target.rect.height + 8, window.innerHeight - 40);

  return (
    <button
      type="button"
      // mousedown 会清掉浏览器选区，先 preventDefault 保住它（点击时还要用 DOM 选区状态兜底）。
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onPick(target)}
      style={{ top, left, width }}
      className="panel-pop fixed z-50 inline-flex h-8 items-center justify-center gap-1 rounded-full border border-foreground/12 bg-card text-2xs font-medium text-foreground shadow-panel-lg transition hover:border-brand/60 print:hidden"
      title="评论选中的这段"
    >
      <MessageSquare className="size-3 text-brand" />
      评论
    </button>
  );
}
