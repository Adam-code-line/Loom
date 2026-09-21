"use client";

import type { Artifact } from "@/lib/artifacts/types";
import { getPreviewTheme } from "@/lib/artifacts/themes";

/**
 * 工作台底部状态栏（32px）。
 *
 * 只放"回答用户当下疑问"的信息：有多少区块、在什么视口下看、主题是什么、
 * 存到哪里了。刻意不堆 API 用量这类与当前操作无关的数字。
 */
export function StatusBar({
  artifact,
  viewportLabel,
}: {
  artifact: Artifact;
  viewportLabel: string;
}) {
  const theme = getPreviewTheme(artifact.themeId);

  return (
    <footer className="bar-surface flex h-8 shrink-0 items-center justify-between border-t border-foreground/[0.08] px-3 text-[11px] text-muted-foreground">
      <div className="flex items-center gap-3">
        <span>{artifact.blocks.length} 个区块</span>
        <span className="text-foreground/20">|</span>
        <span>视口 {viewportLabel}</span>
        <span className="text-foreground/20">|</span>
        <span className="flex items-center gap-1.5">
          <span
            className="inline-block size-2 rounded-full border border-foreground/10"
            style={{ background: theme.swatch }}
          />
          {theme.label}
        </span>
      </div>

      <div className="flex items-center gap-3">
        <span className="font-mono">{artifact.id}</span>
        <span className="text-foreground/20">|</span>
        <span>已自动保存</span>
      </div>
    </footer>
  );
}
