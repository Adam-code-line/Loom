"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronDown, Code2, Loader2, Plus, RotateCcw } from "lucide-react";

import { BlockContextProvider, type BlockContextValue } from "@/components/render/block-context";
import { patchBlockContent } from "@/lib/chat/block-patch";
import { parseBlocks } from "@/lib/chat/blocks-parser";
import {
  appendBlock,
  deleteBlock,
  insertableBlocks,
  moveBlock,
} from "@/lib/documents/serialize";

import { DocBlock } from "./DocBlock";
import { DocHistory } from "./DocHistory";
import { useDocumentEditor } from "./useDocumentEditor";

/**
 * 文档正文的**写**视图（P1）。
 *
 * 三种编辑都在这里汇合，但走的是两条不同的路径——这一点很关键：
 *
 *   1. 块内改内容 / 属性 → `patchBlockContent`：只替换那一段原文，**不碰排版**，
 *      未知字段（模型后来加的）也保留。对话里的就地编辑用的是同一个函数。
 *   2. 增 / 删 / 移块 → `serialize`：把每一块的原文切片按新顺序拼回去。
 *      这条路会规整块间空行（`sliceBlocks` 的 trim），块内部一个字符不动。
 *   3. 手写正文 → 直接改整份 content（源码模式）。它同时是"块渲染不出来时的出口"：
 *      坏围栏在这里能看见、能修。
 *
 * 没有富文本编辑器：内容就是 markdown，块只是它的视图。这条边界守住，
 * "导出成 md"和"模型读写"才不需要第二套适配（方案 §4.1）。
 */
export function DocEditor({
  docId,
  initialContent,
  initialUpdatedAt,
}: {
  docId: string;
  initialContent: string;
  initialUpdatedAt: number;
}) {
  const {
    content,
    status,
    error,
    updatedAt,
    conflictDoc,
    update,
    reset,
    takeServer,
    overwrite,
  } = useDocumentEditor({ docId, initialContent, initialUpdatedAt });

  const [sourceMode, setSourceMode] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /** 删块后的 5 秒撤销：只保留"删之前的整份内容"，不依赖版本表。 */
  const [undo, setUndo] = useState<{ prev: string; label: string } | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  function removeBlock(blockId: string, label: string) {
    const prev = content;
    update(deleteBlock(content, blockId));
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndo({ prev, label });
    undoTimerRef.current = setTimeout(() => setUndo(null), 5000);
  }

  const blocks = useMemo(() => parseBlocks(content, { messageId: docId }), [content, docId]);

  const context = useMemo<BlockContextValue>(
    () => ({
      // 文档里没有对话可追问：点击图表 → 什么也不发生（决策 #5）。
      ask: () => {},
      canAsk: false,
      canPatch: true,
      patch: (blockId, props) => {
        const block = blocks.find((item) => item.id === blockId);
        if (!block) return;
        update(patchBlockContent(content, block, props));
      },
    }),
    [blocks, content, update],
  );

  const menu = insertableBlocks();

  return (
    <div>
      {/* 工具条：左边是"加东西"，右边是"存到哪了" */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/[0.07] pb-2 print:hidden">
        <div className="flex items-center gap-1.5">
          <div className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground"
            >
              <Plus className="size-3" />
              插入块
              <ChevronDown className="size-3 opacity-60" />
            </button>

            {menuOpen ? (
              <>
                {/* 点空白处关掉：菜单是轻量的，不值得为它引一套弹层库。 */}
                <button
                  type="button"
                  aria-label="关闭菜单"
                  onClick={() => setMenuOpen(false)}
                  className="fixed inset-0 z-10 cursor-default"
                />
                <div className="absolute left-0 top-full z-20 mt-1 w-44 overflow-hidden rounded-lg border border-foreground/12 bg-card shadow-panel-lg">
                  {menu.map((entry) => (
                    <button
                      key={entry.kind}
                      type="button"
                      onClick={() => {
                        update(appendBlock(content, entry.markdown));
                        setMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs text-foreground transition hover:bg-muted/60"
                    >
                      {entry.label}
                      <code className="font-mono text-[10px] text-muted-foreground">
                        {entry.kind}
                      </code>
                    </button>
                  ))}
                </div>
              </>
            ) : null}
          </div>

          <button
            type="button"
            onClick={() => setSourceMode((v) => !v)}
            title="直接编辑 markdown 原文（块渲染不出来时从这里改）"
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
              sourceMode
                ? "border-foreground/25 bg-foreground/[0.06] text-foreground"
                : "border-foreground/12 bg-card text-muted-foreground shadow-panel hover:border-foreground/25 hover:text-foreground"
            }`}
          >
            <Code2 className="size-3" />
            {sourceMode ? "回到预览" : "源码"}
          </button>
        </div>

        <div className="flex items-center gap-3">
          {/* 块数从当前内容实时数：首屏那份是服务端算的，编辑一次就不准了。 */}
          {!sourceMode ? (
            <span className="text-[11px] text-muted-foreground">{blocks.length} 块</span>
          ) : null}
          <DocHistory
            docId={docId}
            content={content}
            updatedAt={updatedAt}
            onRestored={(doc) => reset(doc.content, doc.updatedAt)}
          />
          <SaveIndicator status={status} error={error} conflict={Boolean(conflictDoc)} />
        </div>
      </div>

      {conflictDoc ? (
        <div className="mt-3 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-xs leading-relaxed text-foreground">
          <span className="inline-flex items-center gap-1 font-medium">
            <AlertTriangle className="size-3.5 text-destructive" />
            这份文档在别处改过了
          </span>
          <span className="ml-1 text-muted-foreground">
            你的改动还在，但直接保存会覆盖掉另一处的版本。先选一个：
          </span>
          <span className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={takeServer}
              className="rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-panel transition hover:border-foreground/25"
            >
              以服务端为准
            </button>
            <button
              type="button"
              onClick={overwrite}
              className="rounded-md border border-destructive/30 px-2 py-1 text-[11px] font-medium text-destructive transition hover:bg-destructive/10"
            >
              用我的覆盖
            </button>
          </span>
        </div>
      ) : null}

      {sourceMode ? (
        <div className="mt-4">
          <textarea
            value={content}
            onChange={(event) => update(event.target.value)}
            spellCheck={false}
            className="min-h-[480px] w-full resize-y rounded-xl border border-foreground/12 bg-card p-4 font-mono text-[13px] leading-relaxed text-foreground outline-none transition focus:border-primary/50"
          />
          <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
            改的是事实来源：围栏写坏了不会被清洗，预览里会退化成源码文本（和对话里的降级行为一致）。
          </p>
        </div>
      ) : blocks.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-foreground/15 p-8 text-center">
          <p className="text-sm text-muted-foreground">
            这份文档还没有内容。可以
            <button
              type="button"
              onClick={() => update(appendBlock(content, "## 小标题\n\n正文"))}
              className="mx-1 font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground"
            >
              插入一段正文
            </button>
            ，或者切到「源码」直接写。
          </p>
        </div>
      ) : (
        <BlockContextProvider value={context}>
          <div className="mt-4 space-y-3">
            {blocks.map((block, index) => (
              <DocBlock
                key={block.id}
                block={block}
                canMoveUp={index > 0}
                canMoveDown={index < blocks.length - 1}
                onMove={(direction) => update(moveBlock(content, block.id, direction))}
                onDelete={() => removeBlock(block.id, `${index + 1} 块（${block.kind}）`)}
                onPatch={(blockId, props) => {
                  const target = blocks.find((item) => item.id === blockId);
                  if (!target) return;
                  update(patchBlockContent(content, target, props));
                }}
              />
            ))}
          </div>
        </BlockContextProvider>
      )}

      {/* 删块的撤销：P1 只能 confirm，删掉就真没了。这里给 5 秒后悔期，
          不引入整篇 undo（那与自动保存、多标签页天然冲突）。 */}
      {undo ? (
        <div className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full border border-foreground/12 bg-foreground px-3 py-2 text-[11px] text-background shadow-panel-lg print:hidden">
          <span>已删除{undo.label}</span>
          <button
            type="button"
            onClick={() => {
              update(undo.prev);
              setUndo(null);
              if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
            }}
            className="inline-flex items-center gap-1 rounded-full bg-background/15 px-2 py-0.5 font-medium transition hover:bg-background/25"
          >
            <RotateCcw className="size-3" />
            撤销
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** 保存状态：只在"有话说"的时候占位，避免一行常驻文字把正文挤下去。 */
function SaveIndicator({
  status,
  error,
  conflict,
}: {
  status: "idle" | "saving" | "saved" | "error" | "conflict";
  error: string | null;
  conflict: boolean;
}) {
  if (conflict) {
    return <span className="text-[11px] text-destructive">有冲突，未保存</span>;
  }
  if (status === "saving") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        保存中…
      </span>
    );
  }
  if (status === "saved") {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
        <Check className="size-3" />
        已保存
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="inline-flex max-w-64 items-center gap-1 truncate text-[11px] text-destructive" title={error ?? undefined}>
        <AlertTriangle className="size-3 shrink-0" />
        {error ?? "保存失败"}
      </span>
    );
  }
  return null;
}
