"use client";

import { useEffect, useRef, useState, type CSSProperties, type ImgHTMLAttributes } from "react";
import { ImageOff } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * 带加载占位的图片（画廊网格 / 详情大图 / 对话右栏预览共用）。
 *
 * 为什么要有它：缩略图按需生成（`?w=` 首次请求要等转码），原图更大；
 * 没有占位时卡片是一片空白，图片"凭空出现"，右栏滚动时尤其明显。
 *
 * 三层状态：
 *   1. **骨架**：`shimmer + animate-shimmer`（与块骨架同一套视觉），图片未就绪时铺满；
 *      容器高度由 img 自身撑（网格靠相册库的 aspect-ratio，详情靠宽高比例），
 *      所以占位尺寸与最终图片一致，加载完成不跳版；
 *   2. **淡入**：加载完成用 opacity 过渡，不硬切；
 *   3. **失败**：停掉动画、留中性底 + 图标（不伪造占位图，§6.1）。
 *
 * 动效尊重 `prefers-reduced-motion`：骨架不闪、图片直接出现。
 * 颜色只吃 tokens（`muted` / `accent` 来自 `.shimmer` 的变量）。
 */
export function GalleryImage({
  src,
  alt,
  /** 外层容器（圆角 / 裁切 / 尺寸约束）。 */
  className,
  /** `img` 自身样式：`object-contain` / `aspect-square object-cover` 等。 */
  imageClassName,
  /** 未加载时的占位比例（宽 / 高）。网格场景由相册库的 `aspect-ratio` 提供，不传。 */
  width,
  height,
  /** `img` 的其余属性（相册库会把 src / alt / 样式塞进来）。 */
  imgProps,
  imageStyle,
  loading = "lazy",
}: {
  src: string;
  alt: string;
  className?: string;
  imageClassName?: string;
  width?: number | null;
  height?: number | null;
  imgProps?: ImgHTMLAttributes<HTMLImageElement>;
  imageStyle?: CSSProperties;
  loading?: "lazy" | "eager";
}) {
  const [status, setStatus] = useState<"loading" | "loaded" | "failed">("loading");
  const ref = useRef<HTMLImageElement | null>(null);

  // 命中缓存 / SSR 直出时 `onLoad` 可能在 hydrate 之前就触发，漏掉就永远停在骨架；
  // 挂载时按 complete 补一次判定（失败图 complete 也是 true，用 naturalWidth 区分）。
  useEffect(() => {
    const img = ref.current;
    if (!img || !img.complete) return;
    setStatus(img.naturalWidth > 0 ? "loaded" : "failed");
  }, [src]);

  const ratio = width && height ? `${width} / ${height}` : undefined;
  const loaded = status === "loaded";
  const failed = status === "failed";

  return (
    <span className={cn("relative block overflow-hidden", className)}>
      {loaded ? null : (
        <span
          aria-hidden
          className={cn(
            "absolute inset-0",
            failed
              ? "bg-muted"
              : "shimmer animate-shimmer motion-reduce:animate-none",
          )}
        />
      )}
      {failed ? (
        <span className="absolute inset-0 flex items-center justify-center text-muted-foreground">
          <ImageOff className="size-4" aria-hidden />
        </span>
      ) : null}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        {...imgProps}
        ref={ref}
        src={src}
        alt={alt}
        loading={loading}
        decoding="async"
        onLoad={() => setStatus("loaded")}
        onError={() => setStatus("failed")}
        style={{ ...(ratio ? { aspectRatio: ratio } : {}), ...imageStyle }}
        className={cn(
          "relative block w-full transition-opacity duration-base ease-weave motion-reduce:transition-none",
          imageClassName,
          loaded ? "opacity-100" : "opacity-0",
        )}
      />
    </span>
  );
}
