"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Layers, SlidersHorizontal, Blocks } from "lucide-react";

import { BlockLibrary } from "./BlockLibrary";
import { Inspector } from "./Inspector";
import { ArtifactChat } from "./ArtifactChat";
import { PreviewPane } from "./PreviewPane";
import { PublishControl } from "./PublishControl";
import { StatusBar } from "./StatusBar";
import type { Artifact, ArtifactBlockNode, ViewportId } from "@/lib/artifacts/types";
import { PREVIEW_THEMES } from "@/lib/artifacts/themes";
import { VIEWPORTS, getViewport } from "@/lib/artifacts/types";
import {
  addBlock,
  moveBlock,
  patchBlockProps,
  removeBlock,
  applyBlocks,
  updateArtifact,
  useArtifact,
} from "@/lib/artifacts/store";
import { cn, nid } from "@/lib/utils";

/**
 * 工件精修工作台骨架。
 *
 *   顶栏：返回 / 工件名（可直接改） / 主题 / 发布
 *   左栏 320px：与工件对话，模型回一个可直接应用的区块提案
 *   中栏 自适应：真实 iframe 预览（视口切换 + 缩放 + 点击选中）
 *   右栏 320px：检视器（从区块 Zod schema 派生表单） / 区块库
 *   底栏 32px：状态
 *
 * 所有编辑都走 lib/artifacts/store 的函数式更新：不可变、可订阅、幂等。
 * 也就是说换成走后端 API 只需要替换 store 内部实现，这一层组件完全不用改。
 */
export function WorkspaceShell({
  artifactId,
  initialArtifact = null,
}: {
  artifactId: string;
  /** RSC 首屏已经查好的工件；有它就能立刻渲染真实内容，不必先闪一帧骨架。 */
  initialArtifact?: Artifact | null;
}) {
  const { artifact } = useArtifact(artifactId, initialArtifact);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<"inspector" | "library">("inspector");
  const [viewportId, setViewportId] = useState<ViewportId>("desktop");

  // 首次拿到工件时默认选中第一个区块，避免右栏空着。
  useEffect(() => {
    if (!artifact) return;
    setSelectedId((prev) => {
      if (prev && artifact.blocks.some((b) => b.id === prev)) return prev;
      return artifact.blocks[0]?.id ?? null;
    });
  }, [artifact]);

  if (!artifact) {
    return (
      <div className="flex h-screen items-center justify-center px-6">
        <div className="max-w-sm text-center">
          <span className="mx-auto inline-flex size-11 items-center justify-center rounded-xl border border-foreground/10 bg-card text-muted-foreground shadow-panel">
            <Layers className="size-5" />
          </span>
          <h1 className="mt-4 text-base font-medium text-foreground">
            没有找到这个工件
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            它可能已被删除，或者链接不完整。可以从一个空白工件重新开始。
          </p>
          <Link
            href="/workspace/new"
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background transition hover:opacity-90"
          >
            新建工件
          </Link>
        </div>
      </div>
    );
  }

  const handleApplyBlocks = (blocks: ArtifactBlockNode[]) => {
    applyBlocks(artifact.id, blocks);
    setSelectedId(blocks[0]?.id ?? null);
  };

  return (
    <div className="flex h-screen flex-col bg-transparent">
      {/* 顶栏 */}
      <header className="bar-surface sticky top-0 z-30 shrink-0 border-b border-foreground/[0.08]">
        <div className="flex h-14 items-center justify-between gap-3 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              href="/"
              title="回到首页"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-brand text-brand-foreground"
            >
              <Layers className="size-3.5" />
            </Link>
            <input
              value={artifact.name}
              onChange={(e) =>
                updateArtifact(artifact.id, (prev) => ({
                  ...prev,
                  name: e.target.value,
                }))
              }
              placeholder="未命名工件"
              className="w-40 min-w-0 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm font-medium text-foreground outline-none transition hover:border-foreground/10 focus:border-foreground/20 focus:bg-card sm:w-56"
            />
            <span className="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground lg:inline-flex">
              <ArrowLeft className="size-3" />
              工件精修
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="hidden sm:inline">主题</span>
              <select
                value={artifact.themeId}
                onChange={(e) =>
                  updateArtifact(artifact.id, (prev) => ({
                    ...prev,
                    themeId: e.target.value,
                  }))
                }
                className="cursor-pointer rounded-lg border border-foreground/12 bg-card px-2 py-1 text-xs text-foreground shadow-panel outline-none focus:border-primary/60"
              >
                {PREVIEW_THEMES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>

            <PublishControl artifactId={artifact.id} />
          </div>
        </div>
      </header>

      {/* 三栏主体 */}
      <div className="flex min-h-0 flex-1">
        {/* 左：对话 */}
        <aside className="hidden w-80 shrink-0 flex-col border-r border-foreground/[0.08] bg-card lg:flex">
          <ArtifactChat artifact={artifact} onApplyBlocks={handleApplyBlocks} />
        </aside>

        {/* 中：预览 */}
        <main className="flex min-w-0 flex-1 flex-col">
          <PreviewPane
            artifact={artifact}
            selectedId={selectedId}
            onSelect={(id) => {
              setSelectedId(id);
              setTab("inspector");
            }}
            viewportId={viewportId}
            onViewportChange={setViewportId}
          />
        </main>

        {/* 右：检视器 / 区块库 */}
        <aside className="flex w-80 shrink-0 flex-col border-l border-foreground/[0.08] bg-card">
          <div className="panel-header-surface flex shrink-0 items-center gap-0.5 border-b border-foreground/[0.07] p-1.5">
            <TabButton
              active={tab === "inspector"}
              onClick={() => setTab("inspector")}
            >
              <SlidersHorizontal className="size-3.5" />
              检视器
            </TabButton>
            <TabButton
              active={tab === "library"}
              onClick={() => setTab("library")}
            >
              <Blocks className="size-3.5" />
              区块库
            </TabButton>
          </div>

          <div className="min-h-0 flex-1">
            {tab === "inspector" ? (
              <Inspector
                artifact={artifact}
                selectedId={selectedId}
                onChangeProps={(nodeId, patch) =>
                  patchBlockProps(artifact.id, nodeId, patch)
                }
                onRemove={(nodeId) => {
                  removeBlock(artifact.id, nodeId);
                  setSelectedId(null);
                }}
                onMove={(nodeId, dir) => moveBlock(artifact.id, nodeId, dir)}
              />
            ) : (
              <BlockLibrary
                onAdd={(node) => {
                  const withId = { ...node, id: node.id || nid("blk") };
                  addBlock(artifact.id, withId);
                  setSelectedId(withId.id);
                  setTab("inspector");
                }}
              />
            )}
          </div>
        </aside>
      </div>

      <StatusBar
        artifact={artifact}
        viewportLabel={getViewport(viewportId).label}
      />
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition",
        active
          ? "bg-card text-foreground shadow-panel"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}


