"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Check, Copy, MessageSquare } from "lucide-react";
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
import {
  blockHintFor,
  hintMatches,
  matchSpanSeqForBlock,
  normalizeAnchorText,
} from "@/lib/documents/comment-anchor";
import { insertableBlocks, type InsertableBlock } from "@/lib/documents/serialize";

import { QuickCommentPopover } from "./QuickCommentPopover";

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
  /** 块旁快捷评论（§5.1 飞书/语雀形态）：comment 档以上才挂。 */
  canComment?: boolean;
  /** 当前内容逐块原文（scanBlockSpans），供悬停块对位出锚点 seq。 */
  spanRaws?: string[];
  /** @ 候选人（协作成员，服务端下发）。 */
  mentionOptions?: Array<{ id: string; label: string }>;
  /** 块旁浮层的发表通路（DocEditor：POST 评论 + 刷新面板数据源）。 */
  postComment?: (body: string, mentions: string[], seq: number | null) => Promise<void>;
  /** 已发表评论的块旁淡显行（seq → 条目，与只读路径共用同一份 map）。 */
  inlineComments?: Map<number, InlineItems>;
  /** 点击块旁评论行 → 打开底部评论面板看全量。 */
  onOpenComments?: () => void;
}

/** 块旁淡显行的条目（与 DocEditor 的 inlineBySeq 同构）。 */
type InlineItems = Array<{
  id: string;
  author: string;
  body: string;
  moved: boolean;
  hint?: string;
}>;

export function BlockNoteDocEditor({
  content,
  onChange,
  editable = true,
  linkTargets,
  canComment = false,
  spanRaws,
  mentionOptions,
  postComment,
  inlineComments,
  onOpenComments,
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

  // ---- 块旁快捷评论（§5.1，飞书/语雀形态）----
  // BlockNote 主路径里悬停任意块（含 markdown 段落/列表项），页边浮出 💬；
  // 点击在该块旁弹出输入浮层就地评论（QuickCommentPopover），seq 由该块
  // 还原出的 markdown 对位回 span 序列得到。对位是尽力而为：对不上传 null
  // （整篇评论），不会错挂。
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [quickComment, setQuickComment] = useState<{
    blockId: string;
    top: number;
    /** 悬停的是代码块：额外给一个复制按钮（内容取 pre 的 textContent）。 */
    isCode?: boolean;
    code?: string;
  } | null>(null);
  /** 复制成功的块（按钮换成对勾 2 秒）。 */
  const [copiedBlockId, setCopiedBlockId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );
  /** 已点开的浮层：锚定 seq + 展示位置线索 + 位置。悬停按钮在浮层开着时让位。 */
  const [quickComposer, setQuickComposer] = useState<{
    seq: number | null;
    top: number;
    hint?: string;
  } | null>(null);
  const rafRef = useRef<number | null>(null);

  const handleMouseMove = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!canComment || !postComment) return;
      const { target } = event;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const wrap = wrapRef.current;
        const node = target as HTMLElement | null;
        // 指针在 💬 按钮上：保持现状（按钮是 wrapper 的 DOM 子节点，
        // mousemove 会冒泡上来，不能把它当"移出块"清掉）。
        if (btnRef.current?.contains(node)) return;
        const el = node?.closest("[data-id]") as HTMLElement | null;
        // 编辑器内边距 / 块间空隙没有 [data-id] 祖先：**保持当前按钮**。
        // 之前在这里清除 hover，导致移向页边按钮的路上（先经过这些空白区）
        // 按钮提前消失——永远够不着。
        if (!el || !wrap || !wrap.contains(el)) return;
        const blockId = el.getAttribute("data-id");
        if (!blockId) return;
        const elRect = el.getBoundingClientRect();
        const wrapRect = wrap.getBoundingClientRect();
        // 代码块额外给复制按钮：从块内 pre 取原始文本（保真，不取 markdown）。
        const codeHost = el.matches('[data-content-type="codeBlock"]')
          ? el
          : el.querySelector<HTMLElement>('[data-content-type="codeBlock"]');
        const isCode = Boolean(codeHost);
        const code = isCode ? (codeHost?.querySelector("pre code")?.textContent ?? "") : undefined;
        // 代码块用代码面（而不是外层块）的顶对齐，复制按钮才与语言 pill 同一行。
        const anchorRect = codeHost?.getBoundingClientRect() ?? elRect;
        const top = Math.max(0, anchorRect.top - wrapRect.top);
        // 同一块、同一位置、同一类型、同一内容时保持原对象：mousemove 每帧
        // 都 setState 会让整棵编辑器重渲染（React DevTools 可见的掉帧源）。
        setQuickComment((prev) =>
          prev &&
          prev.blockId === blockId &&
          Math.abs(prev.top - top) < 1 &&
          Boolean(prev.isCode) === isCode &&
          (prev.code ?? "") === (code ?? "")
            ? prev
            : { blockId, top, isCode, code },
        );
      });
    },
    [canComment, postComment],
  );

  /** 编辑态代码块的一键复制（与只读 CodeBlock 的交互一致：对勾 2 秒）。 */
  const copyBlockCode = useCallback(async () => {
    const code = quickComment?.code;
    const blockId = quickComment?.blockId;
    if (!code || !blockId) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopiedBlockId(blockId);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedBlockId(null), 2000);
    } catch {
      // 非安全上下文 / 用户拒权：保持原状，用户仍可手动选中复制。
    }
  }, [quickComment]);

  function openQuickComposer() {
    if (!quickComment || !postComment) return;
    const block = editor.getBlock(quickComment.blockId) as unknown as
      | DocBlockNode
      | undefined;
    let seq: number | null = null;
    let hint: string | undefined;
    if (block) {
      const blockMarkdown = bnBlocksToDoc(getDocEditor(), [block]);
      if (spanRaws) {
        seq = matchSpanSeqForBlock(blockMarkdown, spanRaws);
      }
      // 展示位置线索：旁注行要挂回这一块（三元组只精确到 span，纯文本
      // 文档的所有段落同属一个 span，没有 hint 旁注行会全挂到首块）。
      hint = seq !== null ? blockHintFor(blockMarkdown) : undefined;
    }
    setQuickComposer({ seq, top: quickComment.top, hint });
    setQuickComment(null);
  }

  // ---- 块旁淡显评论行（§5.1 旁注形态，BlockNote 主路径补齐）----
  // 只读路径的 DocBlock 有 inlineComments 淡显行，主编辑路径之前没有——
  // 发表过的评论只进底部面板，正文旁边看不到。两遍走：
  //   第一遍：每个顶层块还原 markdown → 对位 seq + 归一化文本；
  //   第二遍：评论带 hint（发表时的块文本）就精确挂回那一块；没有 hint
  //   （旧评论）或块编辑后对不上的降级挂 span 首块。点击行打开面板。
  const [inlineRows, setInlineRows] = useState<
    Array<{ blockId: string; top: number; seq: number; items: InlineItems }>
  >([]);
  /**
   * 布局版本：wrapper 尺寸变化（窗口缩放 / 图片加载 / 侧栏开合）时 +1，
   * 触发批注行重测。此前只在 content 变化时测一次，页面布局一变批注就漂移。
   */
  const [layoutTick, setLayoutTick] = useState(0);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    // jsdom 没有 ResizeObserver（UI 回归测试会直接渲染本组件）：有则监听，
    // 没有就只靠 window.resize，不能让测试环境整页崩掉。
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => setLayoutTick((t) => t + 1))
        : null;
    ro?.observe(wrap);
    const onResize = () => setLayoutTick((t) => t + 1);
    window.addEventListener("resize", onResize);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);

  useEffect(() => {
    const map = inlineComments;
    if (!map || map.size === 0) {
      setInlineRows([]);
      return;
    }
    const wrap = wrapRef.current;
    if (!wrap) return;
    const wrapRect = wrap.getBoundingClientRect();
    // 第一遍（data-id 同时存在于 bn-block-outer 与内部块上，只取顶层）。
    type Info = { blockId: string; top: number; seq: number; norm: string };
    const infos: Info[] = [];
    for (const el of wrap.querySelectorAll<HTMLElement>(".bn-block-outer[data-id]")) {
      const blockId = el.getAttribute("data-id");
      if (!blockId) continue;
      const block = editor.getBlock(blockId) as unknown as DocBlockNode | undefined;
      if (!block) continue;
      const md = bnBlocksToDoc(getDocEditor(), [block]);
      const seq = matchSpanSeqForBlock(md, spanRaws ?? []);
      if (seq === null || !map.has(seq)) continue;
      infos.push({
        blockId,
        // 页边批注与块**顶**对齐（与只读路径 DocBlock 的 aside top-0 一致）。
        top: el.getBoundingClientRect().top - wrapRect.top,
        seq,
        norm: normalizeAnchorText(md),
      });
    }
    // 第二遍：hint 精确挂块，落不下的进 leftovers。
    const byBlock = new Map<Info, InlineItems>();
    const leftovers = new Map<number, InlineItems>();
    for (const [seq, items] of map) {
      for (const item of items) {
        const hint = item.hint;
        const target = hint
          ? infos.find((i) => i.seq === seq && hintMatches(hint, i.norm))
          : undefined;
        const bucket = target ?? undefined;
        if (bucket) {
          byBlock.set(bucket, [...(byBlock.get(bucket) ?? []), item]);
        } else {
          leftovers.set(seq, [...(leftovers.get(seq) ?? []), item]);
        }
      }
    }
    // 无 hint（旧评论）/对不上：挂该 span 的第一个块。
    for (const [seq, items] of leftovers) {
      const first = infos.find((i) => i.seq === seq);
      if (!first) continue;
      byBlock.set(first, [...(byBlock.get(first) ?? []), ...items]);
    }
    const rows: Array<{ blockId: string; top: number; seq: number; items: InlineItems }> = [];
    for (const [info, items] of byBlock) {
      rows.push({ blockId: info.blockId, top: info.top, seq: info.seq, items });
    }
    rows.sort((a, b) => a.top - b.top);
    setInlineRows(rows);
  }, [content, inlineComments, spanRaws, editor, layoutTick]);

  return (
    // 沉浸式编辑面（视觉对齐 B 档）：不做"大白纸片"——无卡片边框/背景，
    // 正文直接落在页面底色上，与阅读态视觉连续（点击正文即编辑，光标即入口）。
    // .blocknote-doc class 是 globals.css 覆盖层与 --bn-* 变量的作用域锚点。
    <div
      ref={wrapRef}
      className="blocknote-doc relative mt-4 min-h-[200px]"
      onMouseMove={handleMouseMove}
      onMouseLeave={(e) => {
        // 离开目标不是 💬 按钮才清除：按钮定位在 wrapper 边界之外，
        // 移向它时会先离开 wrapper——这时清了按钮就永远点不到。
        // relatedTarget 在快速移出窗口时可能不是 Node（实测会抛
        // "parameter 1 is not of type 'Node'"），必须先 instanceof 判别。
        const to = e.relatedTarget;
        if (to instanceof Node && btnRef.current?.contains(to)) return;
        setQuickComment(null);
      }}
    >
      {/* 悬停块的 💬：浮在块的**右侧**页边——左侧是 BlockNote 拖拽把手
          （hover 出现在块左上角）的地盘，放左边会和它重叠。右偏移取
          -1.75rem（= 按钮宽度 size-7）：按钮左缘与 wrapper 右缘**齐平
          无空隙**，鼠标从块内移向按钮不会中途命中 wrapper 外的元素触发
          mouseleave（那是按钮"移过去就消失"的根因）。窄屏没有页边，
          贴块右上角。getBoundingClientRect 的差值是滚动不变的，页面
          滚动时按钮跟着块走。 */}
      {/* 代码块复制：贴在代码面右上角（语言 pill 在左上，互不遮挡）。 */}
      {quickComment?.isCode && !quickComposer ? (
        <button
          type="button"
          onClick={() => void copyBlockCode()}
          title={copiedBlockId === quickComment.blockId ? "已复制" : "复制代码"}
          aria-label={copiedBlockId === quickComment.blockId ? "已复制" : "复制代码"}
          style={{ top: quickComment.top + 10 }}
          className="absolute right-6 z-20 flex size-7 items-center justify-center rounded-md border border-[hsl(var(--code-surface-border))] bg-[hsl(var(--code-surface))] text-[hsl(var(--code-muted))] shadow-panel transition hover:text-[hsl(var(--code-text))] print:hidden"
        >
          {copiedBlockId === quickComment.blockId ? (
            <Check className="size-3.5 text-brand" />
          ) : (
            <Copy className="size-3.5" />
          )}
        </button>
      ) : null}
      {quickComment && canComment && !quickComposer ? (
        <button
          ref={btnRef}
          type="button"
          onClick={openQuickComposer}
          title="评论这一段"
          aria-label="评论这一段"
          style={{ top: quickComment.top }}
          className="absolute right-[-1.75rem] z-20 flex size-7 items-center justify-center rounded-md border border-foreground/12 bg-card text-muted-foreground shadow-panel transition hover:border-brand/60 hover:text-foreground max-lg:right-1 print:hidden"
        >
          <MessageSquare className="size-3.5" />
        </button>
      ) : null}
      {/* 快捷评论浮层：贴着块的右侧就地弹出（panel-pop 动画），发表后
          自动收起；位置只在打开那一刻定格，悬停别的块不会拖走它。 */}
      {quickComposer && canComment && postComment ? (
        <QuickCommentPopover
          top={quickComposer.top}
          seq={quickComposer.seq}
          hint={quickComposer.hint}
          mentionOptions={mentionOptions ?? []}
          onPost={postComment}
          onClose={() => setQuickComposer(null)}
        />
      ) : null}
      {/* 已发表评论的**页边批注**：与只读路径 DocBlock 同一形态——挂在
          wrapper 右缘之外（left-full ml-3 w-60，xl 屏才有页边），与被评论
          块顶对齐，左侧细竖线 + 淡显小字，最多显 2 条 + "还有 N 条"。
          点击打开底部评论面板看全量。absolute 定位不参与 BlockNote 的
          文档流，top 由测量 effect 按 DOM 实测给出；同一 span 的多块按
          hint 分挂，key 不能只用 seq（会同 seq 多行）。 */}
      {/* 有未解决评论的块：页边常显一个小 brand 点（§13.3），不再"只有
          悬停才知道有讨论"。悬停同一块时让位给展开的 💬——按 blockId 精确
          互斥，不按坐标猜（代码块的按钮顶与块顶相差 10px）。 */}
      {inlineRows.map((row) =>
        quickComment?.blockId === row.blockId ? null : (
          <button
            key={`dot-${row.blockId}`}
            type="button"
            onClick={onOpenComments}
            disabled={!onOpenComments}
            title={`${row.items.length} 条未解决评论`}
            aria-label={`查看这一段 ${row.items.length} 条未解决评论`}
            style={{ top: row.top + 3 }}
            className="absolute right-[-1.25rem] z-10 flex size-4 items-center justify-center rounded-full border border-brand/40 bg-card shadow-panel transition hover:scale-110 hover:border-brand disabled:cursor-default print:hidden max-xl:hidden"
          >
            <span className="size-1.5 rounded-full bg-brand" />
          </button>
        ),
      )}
      {inlineRows.map((row) => (
        <div
          key={`${row.seq}-${Math.round(row.top)}`}
          style={{ top: row.top }}
          className="pointer-events-none absolute left-full z-10 ml-3 hidden w-60 xl:block print:hidden"
        >
          <div className="space-y-0.5 border-l-2 border-foreground/[0.08] pl-2.5 text-2xs leading-relaxed text-muted-foreground/80">
            {row.items.slice(0, 2).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={onOpenComments}
                disabled={!onOpenComments}
                title={`${item.author}：${item.body}`}
                className="pointer-events-auto block max-w-full truncate text-left transition disabled:cursor-default hover:text-foreground"
              >
                <span className={item.moved ? "italic" : undefined}>
                  {item.author}
                  {item.moved ? "（已移动）" : ""}：
                </span>
                {item.body}
              </button>
            ))}
            {row.items.length > 2 && onOpenComments ? (
              <button
                type="button"
                onClick={onOpenComments}
                className="pointer-events-auto block transition hover:text-foreground"
              >
                还有 {row.items.length - 2} 条评论…
              </button>
            ) : null}
          </div>
        </div>
      ))}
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
