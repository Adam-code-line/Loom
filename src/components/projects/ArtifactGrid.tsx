"use client";

import Link from "next/link";
import { useState } from "react";
import { ExternalLink, Layers, PenLine, Trash2 } from "lucide-react";

import { deleteArtifact, useArtifacts } from "@/lib/artifacts/store";
import type { Artifact } from "@/lib/artifacts/types";
import { formatRelativeTime } from "@/lib/format";

/**
 * 工件卡片网格（项目页）。
 *
 * 与其它卡片不同，这里用客户端的 useArtifacts 而不是纯 RSC：
 * 删除工件必须同时清掉浏览器侧的缓存（否则刚删掉的卡片会"复活"，
 * 因为它还在内存里），因此需要走 store 而不是直接 fetch。
 * `initial` 是 RSC 已经查好的首屏数据，用来消除加载闪动。
 */
export function ArtifactGrid({ initial }: { initial: Artifact[] }) {
  const { artifacts, loading } = useArtifacts(initial);
  const [pendingId, setPendingId] = useState<string | null>(null);

  async function remove(artifact: Artifact) {
    if (pendingId) return;
    if (!window.confirm(`删除工件「${artifact.name}」？该操作不可撤销。`)) return;
    setPendingId(artifact.id);
    try {
      await deleteArtifact(artifact.id);
    } finally {
      setPendingId(null);
    }
  }

  if (loading && artifacts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">正在载入工件…</p>
    );
  }

  if (artifacts.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-foreground/15 p-8 text-center">
        <p className="text-sm text-muted-foreground">
          还没有工件。在对话里让 AI 生成一个页面，或者在
        </p>
        <Link
          href="/workspace/new"
          className="mt-2 inline-block text-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground"
        >
          工作台用模板新建一个
        </Link>
      </div>
    );
  }

  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
      {artifacts.map((artifact) => (
        <div
          key={artifact.id}
          className="group flex flex-col overflow-hidden rounded-2xl border border-foreground/10 bg-card shadow-panel transition hover:-translate-y-0.5 hover:border-foreground/25 hover:shadow-panel-lg"
        >
          <div className="panel-header-surface flex items-center justify-between gap-2 border-b border-foreground/[0.07] px-4 py-2">
            <span className="flex min-w-0 items-center gap-2 text-xs uppercase tracking-wider text-muted-foreground">
              <Layers className="size-3 shrink-0" />
              <span className="truncate">{artifact.themeId} 主题</span>
            </span>
            {artifact.shareId ? (
              <Link
                href={`/p/${artifact.shareId}`}
                target="_blank"
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-0.5 text-[11px] font-medium text-foreground transition hover:border-foreground/25"
                title="打开分享页"
              >
                <ExternalLink className="size-3" />
                已发布
              </Link>
            ) : (
              <span className="shrink-0 text-[11px] text-muted-foreground">
                草稿
              </span>
            )}
          </div>

          <Link href={`/workspace/${artifact.id}`} className="flex-1 p-4">
            <h3 className="text-sm font-medium text-foreground">
              {artifact.name}
            </h3>
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
              {artifact.description || "（无描述）"}
            </p>
            <p className="mt-3 text-[11px] text-muted-foreground">
              {artifact.blocks.length} 个区块 · 更新于{" "}
              {formatRelativeTime(artifact.updatedAt)}
            </p>
          </Link>

          <div className="flex items-center justify-between border-t border-foreground/[0.07] px-4 py-2">
            <Link
              href={`/workspace/${artifact.id}`}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-foreground transition hover:bg-secondary"
            >
              <PenLine className="size-3" />
              打开工作台
            </Link>
            <button
              type="button"
              onClick={() => void remove(artifact)}
              disabled={pendingId !== null}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:cursor-wait disabled:opacity-50"
            >
              <Trash2 className="size-3" />
              {pendingId === artifact.id ? "删除中…" : "删除"}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
