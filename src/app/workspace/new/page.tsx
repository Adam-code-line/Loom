"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Layers, Sparkles } from "lucide-react";

import { ARTIFACT_TEMPLATES } from "@/lib/artifacts/templates";
import { createAndSave } from "@/lib/artifacts/store";
import type { ArtifactBlockNode } from "@/lib/artifacts/types";
import { getBlock } from "@/lib/extensions/registry";
import { nid } from "@/lib/utils";

/**
 * 新建工件：从模板开始。
 *
 * 刻意不做"进页面就自动建一个"——那种写法在刷新、前进后退、Fast Refresh 下
 * 都会悄悄堆出一堆空工件。这里改成显式选择：用户点了哪个模板，才创建哪个工件。
 *
 * 卡片上的骨架直接来自模板声明的 blocks，并且用 Registry 里的 label 显示，
 * 所以它同时也是"当前注册了哪些区块"的一个可视化说明。
 */
export default function NewWorkspacePage() {
  const router = useRouter();
  /** 正在实例化的模板 id。用来禁用按钮，避免连点建出多个相同工件。 */
  const [busyId, setBusyId] = useState<string | null>(null);

  async function instantiate(templateId: string) {
    if (busyId) return;
    const template = ARTIFACT_TEMPLATES.find((t) => t.id === templateId);
    if (!template) return;

    setBusyId(templateId);

    // 重新分配区块 id：同一模板被实例化多次时，节点 id 不会互相冲突。
    const blocks: ArtifactBlockNode[] = template.blocks.map((node) => ({
      ...node,
      id: nid("blk"),
    }));

    // 必须等落库完成再跳转：工作台的 RSC 会直接按 id 去数据库里查这个工件，
    // 抢跑会得到"没有找到这个工件"。
    const artifact = await createAndSave({
      name: template.name,
      description: template.description,
      themeId: template.themeId,
      blocks,
    });
    router.push(`/workspace/${artifact.id}`);
  }

  return (
    <div className="flex min-h-screen flex-col bg-transparent">
      <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08]">
        <div className="container mx-auto flex h-14 items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Link
              href="/"
              title="回到首页"
              className="inline-flex size-7 items-center justify-center rounded-lg bg-brand text-brand-foreground"
            >
              <Layers className="size-3.5" />
            </Link>
            <span className="text-sm font-medium text-foreground">新建工件</span>
          </div>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            返回首页
          </Link>
        </div>
      </header>

      <main className="container mx-auto flex-1 py-12">
        <div className="max-w-2xl">
          <span className="inline-flex items-center gap-2 rounded-full border border-foreground/12 bg-card px-3 py-1 text-xs text-muted-foreground shadow-panel">
            <Sparkles className="size-3.5 text-foreground" />
            模板只决定起点，之后每一块都能改
          </span>
          <h1 className="mt-5 text-3xl font-semibold tracking-tight text-foreground">
            选一个起点
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            工件是一串可编辑的区块：进入工作台后，左侧对话负责提需求，
            中间是真实预览，右侧检视器从每个区块的 Zod schema 自动生成表单。
          </p>
        </div>

        <div className="mt-10 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {ARTIFACT_TEMPLATES.map((template) => (
            <button
              key={template.id}
              type="button"
              onClick={() => void instantiate(template.id)}
              disabled={busyId !== null}
              className="group flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-foreground/10 bg-card text-left shadow-panel transition hover:-translate-y-0.5 hover:border-foreground/25 hover:shadow-panel-lg disabled:cursor-wait disabled:opacity-60"
            >
              <div className="panel-header-surface flex items-center justify-between border-b border-foreground/[0.07] px-4 py-2.5">
                <span className="text-sm font-medium text-foreground">
                  {template.name}
                </span>
                <code className="rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  {template.blocks.length} 块
                </code>
              </div>

              {/* 骨架预览：按顺序列出区块名，空模板给一句提示而不是留白 */}
              <div className="flex-1 space-y-1.5 p-4">
                {template.blocks.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-foreground/15 px-3 py-6 text-center text-[11px] text-muted-foreground">
                    空白起点 · 从区块库添加
                  </p>
                ) : (
                  template.blocks.map((node) => (
                    <div
                      key={node.id}
                      className="flex items-center gap-2 rounded-lg border border-foreground/10 bg-muted/50 px-3 py-2"
                    >
                      <span className="inline-block size-1.5 shrink-0 rounded-full bg-foreground/30" />
                      <span className="truncate text-[11px] text-foreground">
                        {getBlock(node.kind)?.label ?? node.kind}
                      </span>
                    </div>
                  ))
                )}
              </div>

              <p className="border-t border-foreground/[0.07] px-4 py-3 text-[11px] leading-relaxed text-muted-foreground">
                {template.description}
              </p>
            </button>
          ))}
        </div>
      </main>
    </div>
  );
}
