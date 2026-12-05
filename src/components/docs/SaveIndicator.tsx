"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Check, Loader2 } from "lucide-react";

/** 保存态（DocToolbar / DocEditor 共用的一份形状）。 */
export interface SaveState {
  status: "idle" | "saving" | "saved" | "error" | "conflict";
  error: string | null;
  conflict: boolean;
  savedAt: number | null;
}

/** 保存状态：只在"有话说"的时候占位，避免一行常驻文字把正文挤下去。 */
export function SaveIndicator({
  status,
  error,
  conflict,
  savedAt,
}: SaveState) {
  if (conflict) {
    return <span className="text-2xs text-destructive">有冲突，未保存</span>;
  }
  if (status === "saving") {
    return (
      <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        保存中…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground">
        <Check className="size-3" />
        已保存{savedAt ? <SavedAgo at={savedAt} /> : null}
      </span>
    );
  }
  if (status === "error") {
    return (
      <span
        className="inline-flex max-w-64 items-center gap-1 truncate text-2xs text-destructive"
        title={error ?? undefined}
      >
        <AlertTriangle className="size-3 shrink-0" />
        {error ?? "保存失败"}
      </span>
    );
  }
  return null;
}

/** "已保存 · 刚刚 / N 分钟前"：让用户随时能回答"现在这份是新的吗"。 */
function SavedAgo({ at }: { at: number }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 15000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor((Date.now() - at) / 1000);
  const label =
    seconds < 60
      ? "刚刚"
      : seconds < 3600
        ? `${Math.floor(seconds / 60)} 分钟前`
        : seconds < 86400
          ? `${Math.floor(seconds / 3600)} 小时前`
          : `${Math.floor(seconds / 86400)} 天前`;
  return <span className="text-muted-foreground/70">· {label}</span>;
}
