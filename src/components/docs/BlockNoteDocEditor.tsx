"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BlockNoteEditor,
  BlockNoteSchema,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
} from "@blocknote/core";
import {
  createReactBlockSpec,
  getDefaultReactSlashMenuItems,
  SuggestionMenuController,
} from "@blocknote/react";
// BlockNoteView（带 Mantine ComponentsContext 的成品壳）在 mantine 包里。
import { BlockNoteView } from "@blocknote/mantine";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import { Settings2 } from "lucide-react";
import { useTheme } from "next-themes";

import type { Block } from "@/lib/chat/blocks-schema";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import {
  blocksFingerprint,
  bnBlocksToDoc,
  contentToBnBlocks,
  fencePayload,
  getDocEditor,
  LOOM_BLOCK_TYPE,
  loomBlockPropSchema,
  type DocBlockNode,
} from "@/lib/documents/blocknote-serialize";
import { insertableBlocks, type InsertableBlock } from "@/lib/documents/serialize";

import { BlockEditPanel } from "@/components/render/BlockEditPanel";
import { BlockScheduler } from "@/components/render/BlockScheduler";

/**
 * BlockNote 编辑面（编辑器升级方案 P2，主编辑路径）。
 *
 * 职责切分（方案 §7.1）：markdown 段落（标题/列表/表格/代码/引用）交给
 * BlockNote——slash 菜单 / 拖拽 handle / 格式工具条 / 表格行列点加开箱即得；
 * Loom 类型化块桥接成自定义节点，**渲染复用现有 BlockScheduler**（对话、
 * 阅读、编辑三面同一套渲染器），配置仍走 BlockEditPanel（Zod 表单 + safeParse
 * 原样复用）。存储模型一行不动：进出都过 `blocknote-serialize`。
 *
 * 三个关键机制：
 *  - **未编辑透传**：onChange 里先对比 fingerprint，用户没真改就透传原文——
 *    remark 的往返规整（列表符号 / 引用空格 / 表格对齐）不会污染没动过的段落；
 *  - **回环防护**：自己 emit 出去的 content 不能当"外部改写"灌回编辑器，
 *    靠 lastEmitted 判别（外部 reset/undo 才走整体替换）；
 *  - **坏围栏可见**：解析失败的围栏只是 loomBlock.raw 原样躺着，渲染成
 *    degraded 卡——看得见，回源码模式修（方案 §7.3）。
 *
 * 本组件经 next/dynamic（ssr:false）惰性加载：BlockNote 的编辑包体只进
 * 编辑态的 chunk（three 分包先例，方案 §7.4 的 300KB 预算）。
 */

/** 围栏段 → Loom 块（BlockScheduler 渲染）+ 齿轮开表单。 */
function LoomBlockView({
  block,
  editor,
}: {
  block: DocBlockNode;
  editor: BlockNoteEditor<never, never, never>;
}) {
  const [editing, setEditing] = useState(false);
  const props = (block as unknown as { props?: Record<string, unknown> }).props ?? {};
  const kind = String(props.kind ?? "");
  const raw = String(props.raw ?? "");
  void editor;

  // 从序列化层存好的 data 重建块（渲染语义与阅读面一致：同一 schema 平铺载荷）。
  const loomBlock = useMemo<Block | null>(() => {
    try {
      const data = JSON.parse(String(props.data ?? "{}"));
      return { kind, id: String(block.id), ...data } as Block;
    } catch {
      return { kind: "degraded", id: String(block.id), raw } as unknown as Block;
    }
  }, [block.id, kind, props.data, raw]);

  const parsedBlock = loomBlock as ParsedBlock | null;
  if (!parsedBlock) return null;

  return (
    <div className="group/loomblock relative">
      <BlockScheduler block={parsedBlock} />
      <button
        type="button"
        title="编辑这个块的配置"
        aria-label="编辑这个块的配置"
        onClick={() => setEditing((v) => !v)}
        className="absolute right-1 top-1 inline-flex size-6 items-center justify-center rounded-md border border-foreground/12 bg-card/95 p-0.5 text-muted-foreground opacity-0 shadow-panel transition hover:text-foreground group-hover/loomblock:opacity-100 print:hidden"
      >
        <Settings2 className="size-3" />
      </button>
      {editing ? (
        <div className="panel-pop absolute right-0 top-8 z-30 max-h-[min(70vh,32rem)] w-[min(22rem,calc(100vw-2.5rem))] overflow-y-auto overscroll-contain rounded-xl border border-foreground/12 bg-card shadow-panel-lg">
          <BlockEditPanel
            variant="popover"
            block={parsedBlock}
            onClose={() => setEditing(false)}
            onSave={(next) => {
              editor.updateBlock(block.id, {
                props: { data: JSON.stringify(next) },
              } as never);
              setEditing(false);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

const loomBlockSpec = createReactBlockSpec(
  {
    type: LOOM_BLOCK_TYPE,
    propSchema: loomBlockPropSchema,
    content: "none",
  },
  {
    render: (props) => (
      <LoomBlockView
        block={props.block as unknown as DocBlockNode}
        editor={props.editor as unknown as BlockNoteEditor<never, never, never>}
      />
    ),
  },
);

/** 编辑器 schema：默认块 + loomBlock（React 渲染版）。 */
export const liveSchema = new BlockNoteSchema({
  // createReactBlockSpec 返回工厂，schema 要的是 spec 实例——调用一次。
  blockSpecs: { ...defaultBlockSpecs, [LOOM_BLOCK_TYPE]: loomBlockSpec() },
  inlineContentSpecs: defaultInlineContentSpecs,
  styleSpecs: defaultStyleSpecs,
});

export type LiveEditor = (typeof liveSchema)["BlockNoteEditor"];

export interface BlockNoteDocEditorProps {
  content: string;
  onChange: (next: string) => void;
  editable?: boolean;
  /** [[ 双链候选（owner 库标题清单，已剔除本文档）。 */
  linkTargets?: Array<{ id: string; title: string }>;
}

export function BlockNoteDocEditor({
  content,
  onChange,
  editable = true,
  linkTargets,
}: BlockNoteDocEditorProps) {
  const { resolvedTheme } = useTheme();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const editorRef = useRef<LiveEditor | null>(null);
  if (!editorRef.current) {
    editorRef.current = BlockNoteEditor.create({
      schema: liveSchema,
      // 转换走 headless 单例（serialize 层），初始文档一次成型。
      initialContent: contentToBnBlocks(getDocEditor(), content) as never,
    }) as LiveEditor;
  }
  const editor = editorRef.current;

  /** 挂载时的文档指纹：onChange 对比它决定透传还是序列化。 */
  const initialFpRef = useRef("");
  if (initialFpRef.current === "") {
    initialFpRef.current = blocksFingerprint(editor.document as never);
  }
  /** 挂载时的原文：透传时发它（逐字节），不是序列化产物。 */
  const originalRef = useRef(content);
  /** 自己 emit 出去的最新内容：区别"外部改写"与"回流"。 */
  const lastEmittedRef = useRef<string | null>(null);

  useEffect(() => {
    const unsub = editor.onChange((e) => {
      const blocks = e.document;
      if (blocksFingerprint(blocks as never) === initialFpRef.current) {
        // 没真改（含改了又改回原样）：透传原文，remark 规整不落地。
        lastEmittedRef.current = originalRef.current;
        onChangeRef.current(originalRef.current);
        return;
      }
      // 序列化也走 headless 转换器（serialize 层口径统一，live 编辑器只管交互）。
      const next = bnBlocksToDoc(getDocEditor(), blocks as never);
      lastEmittedRef.current = next;
      onChangeRef.current(next);
    });
    return unsub;
  }, [editor]);

  // 外部 content 改写（版本回滚 / 撤销 / 换文档）→ 整体替换编辑器文档。
  // 挂载首跑必须跳过：初始文档已在 create 时灌好，lastEmitted 为 null
  // 不代表"外部改写过"。
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    if (content === lastEmittedRef.current) return;
    const blocks = contentToBnBlocks(getDocEditor(), content) as never;
    editor.replaceBlocks(editor.document, blocks);
    originalRef.current = content;
    initialFpRef.current = blocksFingerprint(editor.document as never);
    lastEmittedRef.current = null;
  }, [content, editor]);

  // slash 菜单：默认项（段落级）+ Loom 块模板（插骨架 = loomBlock 节点）。
  const slashGetItems = useMemo(() => {
    const defaults = getDefaultReactSlashMenuItems(editor as never);
    const loomItems: Array<{
      title: string;
      subtext: string;
      group: string;
      onItemClick: () => void;
    }> = insertableBlocks().map((entry: InsertableBlock) => ({
      title: entry.label,
      subtext: `插入 ${entry.kind} 块`,
      group: "Loom 块",
      onItemClick: () => {
        const cursor = editor.getTextCursorPosition();
        editor.insertBlocks(
          [
            {
              type: LOOM_BLOCK_TYPE,
              props: {
                kind: entry.kind,
                data: JSON.stringify(fencePayload(entry.markdown)),
                raw: entry.markdown,
              },
            },
          ] as never,
          cursor.block,
          "after",
        );
      },
    }));
    return [...defaults, ...loomItems] as never;
  }, [editor]);

  // [[ 双链补全（P3 功能不回退，方案 §7.4）。
  const wikiGetItems = useMemo(() => {
    const targets = linkTargets ?? [];
    return async (query: string) => {
      const q = query.toLowerCase().replace(/^\[+/, "");
      return targets
        .filter((t) => t.title.toLowerCase().includes(q))
        .slice(0, 8)
        .map((t) => ({
          title: t.title,
          onItemClick: () => {
            editor.insertInlineContent([`[[${t.title}]]`] as never);
          },
        }));
    };
  }, [editor, linkTargets]);

  return (
    <div className="blocknote-doc mt-4 min-h-[min(70vh,560px)] rounded-xl border border-foreground/12 bg-card transition focus-within:border-primary/50">
      <BlockNoteView
        editor={editor}
        editable={editable}
        theme={resolvedTheme === "dark" ? "dark" : "light"}
        slashMenu={false}
        emojiPicker={false}
      >
        <SuggestionMenuController triggerCharacter="/" getItems={slashGetItems} />
        {linkTargets && linkTargets.length > 0 ? (
          <SuggestionMenuController triggerCharacter="[[" getItems={wikiGetItems} />
        ) : null}
      </BlockNoteView>
    </div>
  );
}
