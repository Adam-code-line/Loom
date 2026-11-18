"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, FileOutput, Layers, Loader2, Trash2 } from "lucide-react";

import { LogoMark } from "@/components/brand/Logo";

import { PublishControl } from "./PublishControl";
import type { Artifact } from "@/lib/artifacts/types";
import { PREVIEW_THEMES } from "@/lib/artifacts/themes";
import {
  deleteArtifact,
  removeBlock,
  updateArtifact,
  useArtifact,
} from "@/lib/artifacts/store";
import { getBlock } from "@/lib/extensions/registry";

/**
 * 工件 = **块的仓库 / 收藏夹**。
 *
 * 它不是一个页面编辑器。这里没有预览、没有检视器、没有区块库：
 * 工件里的每一块都来自对话（对话里点块上的「转工件」收进来），
 * 这一页只负责"存住 + 看得见 + 能清理"。
 *
 * 为什么要降级：三栏精修（对话 + iframe 预览 + 属性表单）把重心放在
 * "手工雕一页"上，而项目当前的基本功能是**对话出块**。编辑型 UI 既
 * 分散注意力，又维护着一整套与对话重复的渲染/表单逻辑。先把它收回到
 * 仓库，等基本功能稳了再决定要不要长回编辑能力。
 *
 * 块在这里用**它自己的渲染器**渲染（`getBlock(kind).render`），与对话里
 * 看到的是同一份实现，因此不会出现"收藏里长得和对话里不一样"。
 * 交互（追问 / 编辑）依赖的 BlockContext 在这里没有提供者，块会自动
 * 退化成纯展示——这正是仓库该有的样子。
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
  const router = useRouter();
  const [removing, setRemoving] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [converting, setConverting] = useState(false);

  /**
   * 一键转文档（§7.2 期⑤）：存量工件迁移到文档体系的出口。服务端
   * 序列化 → 建文档 → **删工件**（用户拍板转完即删）一个事务完成。
   * 已发布工件的分享链接会随删除级联失效——发布过就先确认。
   */
  async function toDocument() {
    if (converting || !artifact) return;
    const published = Boolean(artifact.shareId || artifact.publishedAt);
    const msg = published
      ? `把「${artifact.name}」转成文档并删除该工件？注意：它已发布，分享链接会随之失效。`
      : `把「${artifact.name}」转成文档并删除该工件？内容会原样搬进文档。`;
    if (!window.confirm(msg)) return;
    setConverting(true);
    try {
      const res = await fetch(`/api/artifacts/${artifact.id}/to-document`, { method: "POST" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { document?: { id?: string } };
      if (!data.document?.id) throw new Error("服务端没有返回文档 id");
      router.push(`/docs/${data.document.id}`);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : "转换失败");
      setConverting(false);
    }
  }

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
            它可能已被删除，或者链接不完整。工件是从对话里收藏来的——
            该入口已退役，现在回到对话用「存为文档」沉淀内容即可。
          </p>
          <Link
            href="/c/new"
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background transition hover:opacity-90"
          >
            回到对话
          </Link>
        </div>
      </div>
    );
  }

  const theme = PREVIEW_THEMES.find((t) => t.id === artifact.themeId);
  // 主题是"换一组 CSS 变量"，不需要 iframe：直接盖在容器上即可。
  // 变量默认值由 Tailwind addBase 写进父文档（见 lib/theme/tokens.ts）。
  const themeVars = (theme?.vars ?? {}) as React.CSSProperties;

  async function remove() {
    if (deleting) return;
    if (!window.confirm(`删除工件「${artifact!.name}」？该操作不可撤销。`)) return;
    setDeleting(true);
    try {
      await deleteArtifact(artifact!.id);
      router.push("/projects");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="flex h-screen flex-col bg-transparent">
      {/* 顶栏 */}
      <header className="bar-surface sticky top-0 z-30 shrink-0 border-b border-foreground/[0.08]">
        <div className="flex h-14 items-center justify-between gap-3 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              href="/projects"
              title="回到项目"
              className="inline-flex shrink-0 items-center justify-center"
            >
              <LogoMark size={24} />
            </Link>
            <input
              value={artifact.name}
              onChange={(e) =>
                updateArtifact(artifact.id, (prev) => ({
                  ...prev,
                  name: e.target.value,
                }))
              }
              placeholder="未命名收藏"
              className="w-40 min-w-0 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm font-medium text-foreground outline-none transition hover:border-foreground/10 focus:border-foreground/20 focus:bg-card sm:w-56"
            />
            <span className="hidden shrink-0 items-center gap-1 text-xs text-muted-foreground lg:inline-flex">
              <ArrowLeft className="size-3" />
              {artifact.blocks.length} 个块
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void toDocument()}
              disabled={converting}
              title="把整个工件转成一篇文档并删除该工件（存量迁移出口；已发布的分享链接会随之失效）"
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-foreground/12 bg-card px-2 py-1.5 text-xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-50"
            >
              {converting ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <FileOutput className="size-3.5" />
              )}
              转为文档
            </button>

            <PublishControl artifactId={artifact.id} />

            <button
              type="button"
              onClick={() => void remove()}
              disabled={deleting}
              title="删除这个工件"
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg border border-foreground/12 bg-card text-muted-foreground shadow-panel transition hover:border-destructive/40 hover:text-destructive disabled:cursor-wait disabled:opacity-50"
            >
              <Trash2 className="size-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* 主体：块的列表 */}
      <main className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-3xl px-4 py-6">
          <p className="mb-4 text-xs text-muted-foreground">
            存量工件仓库（工件入口已退役，不再新增）：右上角「转为文档」
            可把这里的内容迁进文档体系。
          </p>

          {artifact.blocks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-foreground/15 p-10 text-center">
              <p className="text-sm text-muted-foreground">这个收藏还是空的</p>
              <Link
                href="/c/new"
                className="mt-2 inline-block text-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground"
              >
                去对话里产出点东西
              </Link>
            </div>
          ) : (
            <div className="space-y-4">
              {artifact.blocks.map((node) => (
                <BlockCard
                  key={node.id}
                  node={node}
                  themeVars={themeVars}
                  removing={removing === node.id}
                  onRemove={async () => {
                    setRemoving(node.id);
                    try {
                      removeBlock(artifact.id, node.id);
                    } finally {
                      setRemoving(null);
                    }
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

/**
 * 仓库里的一张块卡片：块渲染 + 一个"移除"。
 *
 * 刻意不做上移/下移/改属性：排序与精修是编辑器的职责，仓库只需要
 * "这块我还要不要"。真要改内容，回到对话里让它重新产出一块更省事。
 */
function BlockCard({
  node,
  themeVars,
  removing,
  onRemove,
}: {
  node: { id: string; kind: string; props: Record<string, unknown> };
  themeVars: React.CSSProperties;
  removing: boolean;
  onRemove: () => void;
}) {
  const spec = getBlock(node.kind);

  return (
    <section className="overflow-hidden rounded-2xl border border-foreground/10 bg-card shadow-panel">
      <header className="panel-header-surface flex items-center justify-between gap-2 border-b border-foreground/[0.07] px-4 py-2">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-xs font-medium text-foreground">
            {spec?.label ?? node.kind}
          </span>
          <code className="shrink-0 rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
            {node.kind}
          </code>
        </span>
        <button
          type="button"
          onClick={onRemove}
          disabled={removing}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:cursor-wait disabled:opacity-50"
        >
          <Trash2 className="size-3" />
          {removing ? "移除中…" : "移除"}
        </button>
      </header>

      <div style={themeVars} className="overflow-hidden">
        {spec ? (
          spec.render({ payload: node.props as never })
        ) : (
          <div className="flex min-h-[120px] flex-col items-center justify-center gap-1 border border-dashed">
            <p className="text-sm text-muted-foreground">未注册的块</p>
            <code className="font-mono text-xs text-muted-foreground">
              {node.kind}
            </code>
          </div>
        )}
      </div>
    </section>
  );
}
