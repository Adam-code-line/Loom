"use client";

import { useEffect, useMemo, useRef } from "react";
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
// 中文 UI 字典：slash 菜单（一级标题/引用…）、格式工具条 tooltip、占位符、
// 拖拽 handle / 表格 handle 菜单全部中文化（同包同版本，无需额外依赖）。
import { zh } from "@blocknote/core/locales";
// BlockNoteView（带 Mantine ComponentsContext 的成品壳）在 mantine 包里。
import { BlockNoteView } from "@blocknote/mantine";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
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

import { BlockScheduler } from "@/components/render/BlockScheduler";

/**
 * BlockNote 编辑面（编辑器升级方案 P2，主编辑路径）。
 *
 * 职责切分（方案 §7.1）：markdown 段落（标题/列表/表格/代码/引用）交给
 * BlockNote——slash 菜单 / 拖拽 handle / 格式工具条 / 表格行列点加开箱即得；
 * Loom 类型化块桥接成自定义节点，**渲染复用现有 BlockScheduler**（对话、
 * 阅读、编辑三面同一套渲染器），编辑面里**只读**（B 档拍板：配置修改走
 * 源码模式或让 AI 重新生成，双事实来源的表单双写已整段移除）。
 * 存储模型一行不动：进出都过 `blocknote-serialize`。
 *
 * 三个关键机制：
 *  - **未编辑透传**：onChange 里先对比 fingerprint，用户没真改就透传原文——
 *    remark 的往返规整（列表符号 / 引用空格 / 表格对齐）不会污染没动过的段落；
 *  - **回环防护**：自己 emit 出去的 content 不能当"外部改写"灌回编辑器，
 *    靠 lastEmitted 判别；程序性变更（回滚/撤销/patch）派发的 onChange 回声
 *    用指纹识别并吞掉（否则规整文本回流 → 无限循环）；
 *  - **差异同步**：外部改写优先逐块 updateBlock 就地更新，整体 replaceBlocks
 *    只留给结构变化——一次性重建全部自定义 React 块会与 ProseMirror 的读取
 *    时序交错，偶发 "Cannot read properties of null (reading 'firstChild')"；
 *  - **坏围栏可见**：解析失败的围栏只是 loomBlock.raw 原样躺着，渲染成
 *    degraded 卡——看得见，回源码模式修（方案 §7.3）。
 *
 * 本组件经 next/dynamic（ssr:false）惰性加载：BlockNote 的编辑包体只进
 * 编辑态的 chunk（three 分包先例，方案 §7.4 的 300KB 预算）。
 */

/**
 * 围栏段 → Loom 块（BlockScheduler 渲染）。
 *
 * 编辑面里**只读**（B 档拍板）：不挂齿轮/BlockEditPanel。原因——表单保存
 * 曾横跨「BN 节点 props.data（渲染用）+ 围栏原文 props.raw（持久化用）」
 * 两个事实来源，实测反复丢数据（diff 误当全量、data/raw 漂移、updateBlock
 * 与 ProseMirror 的 DOM 竞态）。配置修改走「更多 → 源码模式」（原文是唯一
 * 事实来源）或让 AI 重新生成；对话区/阅读区的就地编辑不受影响。
 */
function LoomBlockView({ block }: { block: DocBlockNode }) {
  const props = (block as unknown as { props?: Record<string, unknown> }).props ?? {};
  const kind = String(props.kind ?? "");
  const raw = String(props.raw ?? "");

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
    // BN 的 .bn-block-content 是 flex；根容器不加 min-w-0 会按内容撑宽，
    // 内部 TableBlock 的 overflow-x-auto 就拿不到确定宽度（长表格溢出叠盖）。
    <div className="group/loomblock relative w-full min-w-0">
      <BlockScheduler block={parsedBlock} />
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
      <LoomBlockView block={props.block as unknown as DocBlockNode} />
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
      // 中文 UI（slash 菜单/格式工具条/占位符/handle 菜单），0.57 同包字典。
      dictionary: zh,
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
  /** 当前事实来源（父组件 content）的 ref 镜像，给 onChange 做等价判断。 */
  const contentRef = useRef(content);
  contentRef.current = content;
  /**
   * 程序性整体替换后的文档指纹。replaceBlocks 会（同步或异步）派发一次
   * onChange——那是"回声"，不是用户编辑：emit 会把规整后的文本回流成新
   * content，进而再次触发 replaceBlocks，形成无限循环（点击插入块时报
   * Maximum update depth exceeded）。用指纹识别并吞掉这次回声。
   */
  const echoFpRef = useRef<string | null>(null);

  useEffect(() => {
    const unsub = editor.onChange((e) => {
      const blocks = e.document;
      const fp = blocksFingerprint(blocks as never);

      if (echoFpRef.current !== null && fp === echoFpRef.current) {
        // 文档没被用户再改动：只对齐判据，不回流。
        echoFpRef.current = null;
        lastEmittedRef.current = contentRef.current;
        return;
      }
      if (fp === initialFpRef.current) {
        // 没真改（含改了又改回原样）：透传原文，remark 规整不落地。
        lastEmittedRef.current = originalRef.current;
        onChangeRef.current(originalRef.current);
        return;
      }
      // 序列化也走 headless 转换器（serialize 层口径统一，live 只管交互）。
      const next = bnBlocksToDoc(getDocEditor(), blocks as never);
      if (next === contentRef.current) return; // 已一致，不必 emit
      lastEmittedRef.current = next;
      onChangeRef.current(next);
    });
    return unsub;
  }, [editor]);

  // 外部 content 改写（版本回滚 / 撤销 / 多标签同步 / AI patch）→ 同步编辑器文档。
  // 挂载首跑必须跳过：初始文档已在 create 时灌好，lastEmitted 为 null
  // 不代表"外部改写过"。
  //
  // ⚠️ 优先**差异更新**而不是整体 replaceBlocks：整体替换会一次性卸载全部
  // loomBlock（content:"none" 的自定义 React 块），ProseMirror 读取块信息与
  // React 卸载时序交错，偶发 "Cannot read properties of null (reading
  // 'firstChild')"。节点数与类型序列一致时逐块 updateBlock（就地），只有
  // 结构变化（插/删块）才整体替换。
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    if (content === lastEmittedRef.current) return;

    const nextBlocks = contentToBnBlocks(getDocEditor(), content) as never as DocBlockNode[];
    // 在 replace/update **之前**登记回声指纹：两者都会（同步）派发一次
    // onChange——那是"回声"不是用户编辑，emit 会把规整文本回流成新 content
    // → 再触发同步 → 无限循环。同步派发的回声只能靠提前登记来识别。
    echoFpRef.current = blocksFingerprint(nextBlocks as never);
    const current = [...(editor.document as never as DocBlockNode[])];
    const sameShape =
      current.length > 0 &&
      current.length === nextBlocks.length &&
      current.every((b, i) => (b.type as string) === (nextBlocks[i].type as string));

    if (sameShape) {
      // 逐块就地更新（fingerprint 剥 id：重解析生成的新 id 不算差异）。
      current.forEach((b, i) => {
        const nb = nextBlocks[i];
        if (blocksFingerprint([b]) === blocksFingerprint([nb])) return;
        editor.updateBlock(b.id, { ...nb, id: b.id } as never);
      });
    } else {
      editor.replaceBlocks(editor.document, nextBlocks as never);
    }

    originalRef.current = content;
    initialFpRef.current = blocksFingerprint(editor.document as never);
    // 标记这个 content 已消化（不能置 null，否则同一次改写会被反复灌回）。
    lastEmittedRef.current = content;
  }, [content, editor]);

  // slash 菜单：默认项（中文标题随 dictionary）+ Loom 块模板。
  // ⚠️ getItems 必须是 (query) => Promise<Item[]>：传数组会让 BN 内部
  // 调用 getItems(query) 时报 "t is not a function"（0.57 压缩变量名）。
  // ⚠️ 菜单项以 title 作 React key：BN 中文字典默认项也有「表格」（原生
  // markdown 表），撞名即报 "Encountered two children with the same key"。
  // 撞名的 Loom 块在这里取显示别名；aliases 保留原词，搜索不受影响。
  const slashGetItems = useMemo(() => {
    const defaults = getDefaultReactSlashMenuItems(editor as never);
    const TITLE_ALIAS: Partial<Record<string, string>> = {
      table: "数据表格",
    };
    const loomItems = insertableBlocks().map((entry: InsertableBlock) => ({
      title: TITLE_ALIAS[entry.kind] ?? entry.label,
      subtext: `插入「${entry.label}」`,
      group: "Loom 块",
      aliases: [entry.kind, entry.label],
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
    const items = [...defaults, ...loomItems] as Array<{
      title: string;
      subtext?: string;
      group?: string;
      aliases?: string[];
    }>;
    return async (query: string) => {
      const q = query.toLowerCase().trim();
      if (!q) return items as never;
      return items.filter((item) =>
        [item.title, item.subtext ?? "", item.group ?? "", ...(item.aliases ?? [])]
          .join(" ")
          .toLowerCase()
          .includes(q),
      ) as never;
    };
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
    // 沉浸式编辑面（视觉对齐 B 档）：不做"大白纸片"——无卡片边框/背景，
    // 正文直接落在页面底色上，与阅读态视觉连续（点击正文即编辑，光标即入口）。
    // .blocknote-doc class 是 globals.css 覆盖层与 --bn-* 变量的作用域锚点。
    <div className="blocknote-doc mt-4 min-h-[200px]">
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
