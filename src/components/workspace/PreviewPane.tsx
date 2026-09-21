"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Monitor, Smartphone, Tablet } from "lucide-react";

import { PreviewFrame } from "@/components/preview";
import type { Artifact, ViewportId } from "@/lib/artifacts/types";
import { VIEWPORTS, getViewport } from "@/lib/artifacts/types";
import { themeToCss } from "@/lib/artifacts/themes";
import { getBlock } from "@/lib/extensions/registry";
import { defaultTheme } from "@/themes/default";
import { cn } from "@/lib/utils";

/**
 * 预览面板：视口切换 + 缩放 + 真实 iframe 渲染。
 *
 * 缩放用 transform 实现而不是改 iframe 宽度——只有逻辑视口宽度不变，
 * 媒体查询与栅格断点才会按"真实设备"生效，所见即所得。
 *
 * 主题通过注入 CSS 变量实现（见 lib/artifacts/themes.ts），
 * 区块只引用语义变量，因此新增区块自动跟随主题。
 */

const VIEWPORT_ICONS: Record<ViewportId, typeof Monitor> = {
  desktop: Monitor,
  tablet: Tablet,
  mobile: Smartphone,
};

export function PreviewPane({
  artifact,
  selectedId,
  onSelect,
  viewportId,
  onViewportChange,
}: {
  artifact: Artifact;
  selectedId: string | null;
  onSelect: (blockId: string) => void;
  /** 视口由外层持有：底部状态栏也要显示，提升一层比双向同步更简单。 */
  viewportId: ViewportId;
  onViewportChange: (id: ViewportId) => void;
}) {
  const [zoomValue, setZoomValue] = useState<number | "fit">("fit");
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState(0);

  const viewport = getViewport(viewportId);
  const themeCss = useMemo(
    () => themeToCss(artifact.themeId),
    [artifact.themeId],
  );

  // 舞台宽度变化 → 重算"适应宽度"的缩放比例
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setStageWidth(rect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const zoom = useMemo(() => {
    if (zoomValue !== "fit") return Math.max(0.1, zoomValue / 100);
    if (!stageWidth) return 1;
    return Math.max(0.1, Math.min(1, (stageWidth - 56) / viewport.width));
  }, [zoomValue, stageWidth, viewport.width]);

  return (
    <div className="flex h-full min-w-0 flex-col">
      {/* 工具条 */}
      <div className="panel-header-surface flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-foreground/[0.07] px-3 py-2">
        <div className="flex items-center gap-0.5 rounded-lg border border-foreground/10 bg-card p-0.5 shadow-panel">
          {VIEWPORTS.map((vp) => {
            const Icon = VIEWPORT_ICONS[vp.id];
            const active = vp.id === viewportId;
            return (
              <button
                key={vp.id}
                type="button"
                onClick={() => onViewportChange(vp.id)}
                title={`${vp.label}（${vp.width}px）`}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition",
                  active
                    ? "bg-secondary text-foreground shadow-panel"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-3.5" />
                {vp.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-3">
          <span className="font-mono text-[11px] text-muted-foreground">
            {viewport.width} × {viewport.height} · {Math.round(zoom * 100)}%
          </span>
          <select
            value={String(zoomValue)}
            onChange={(e) =>
              setZoomValue(
                e.target.value === "fit" ? "fit" : Number(e.target.value),
              )
            }
            className="cursor-pointer rounded-lg border border-foreground/12 bg-card px-2 py-1 text-xs text-foreground shadow-panel outline-none focus:border-primary/60"
          >
            <option value="fit">适应宽度</option>
            <option value="50">50%</option>
            <option value="75">75%</option>
            <option value="100">100%</option>
          </select>
        </div>
      </div>

      {/* 舞台 */}
      <div ref={stageRef} className="min-h-0 flex-1 overflow-auto bg-muted/60 p-7">
        <div className="mx-auto">
          <PreviewFrame
            width={viewport.width}
            height={viewport.height}
            zoom={zoom}
            css={themeCss}
            onBlockSelect={onSelect}
            className="mx-auto overflow-hidden rounded-xl border border-foreground/10 shadow-panel-lg"
          >
            <ArtifactBody artifact={artifact} selectedId={selectedId} />
          </PreviewFrame>
        </div>
      </div>
    </div>
  );
}

/**
 * 工件正文：把区块节点按顺序渲染成真实组件。
 *
 * 每个区块包一层 [data-loom-block] 容器，供 iframe 内的点击选中与高亮描边使用。
 */
function ArtifactBody({
  artifact,
  selectedId,
}: {
  artifact: Artifact;
  selectedId: string | null;
}) {
  if (artifact.blocks.length === 0) {
    return (
      <div
        className="flex min-h-[420px] flex-col items-center justify-center gap-2"
        style={{ background: "var(--loom-surface-alt)" }}
      >
        <p className="text-sm" style={{ color: "var(--loom-body)" }}>
          工件还是空的
        </p>
        <p
          className="text-xs"
          style={{ color: "var(--loom-body)", opacity: 0.7 }}
        >
          从右侧「区块库」添加一个区块开始
        </p>
      </div>
    );
  }

  return (
    <div style={{ background: "var(--loom-surface)" }}>
      {artifact.blocks.map((node) => {
        const spec = getBlock(node.kind);
        return (
          <div
            key={node.id}
            data-loom-block={node.id}
            data-loom-selected={node.id === selectedId ? "true" : "false"}
          >
            {spec ? (
              spec.render({ payload: node.props as never, theme: defaultTheme })
            ) : (
              <div
                className="flex min-h-[140px] flex-col items-center justify-center gap-1 border border-dashed"
                style={{ borderColor: "var(--loom-border)" }}
              >
                <p className="text-sm" style={{ color: "var(--loom-body)" }}>
                  未注册的区块
                </p>
                <code
                  className="font-mono text-xs"
                  style={{ color: "var(--loom-body)", opacity: 0.7 }}
                >
                  {node.kind}
                </code>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
