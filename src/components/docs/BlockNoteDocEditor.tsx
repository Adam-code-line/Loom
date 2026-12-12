"use client";

import { useCallback, useMemo } from "react";
import { Check, Copy, MessageSquare } from "lucide-react";
import { SuggestionMenuController } from "@blocknote/react";
// BlockNoteView（带 Mantine ComponentsContext 的成品壳）在 mantine 包里。
import { BlockNoteView } from "@blocknote/mantine";
import "@blocknote/core/fonts/inter.css";
import "@blocknote/mantine/style.css";
import { useTheme } from "next-themes";

import {
  anchorFieldsForSelection,
  blockHintFor,
  type CommentAnchorDraft,
} from "@/lib/documents/comment-anchor";

import { buildSlashItems, buildWikiLinkItems } from "./blocknote-menu";
import { useBnAnnotations } from "./useBnAnnotations";
import type { InlineCommentItem } from "./useDocCommentsController";
import { useBnCodeLines } from "./useBnCodeLines";
import { useBnFind } from "./useBnFind";
import { useBnSync } from "./useBnSync";
import { DocFindBar } from "./DocFindBar";
import { InlineCommentComposer } from "./InlineCommentComposer";
import { kindLabel } from "./DocComments";
import { SelectionCommentButton } from "./SelectionCommentButton";
import { useDomSelectionComment, type DomSelectionTarget } from "./useDomSelectionComment";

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
 * 解耦（B2，行为不变）：
 *  - schema 与 Loom 块渲染 → `blocknote-schema.tsx`
 *  - 编辑器实例 / 双向同步 / 回声防护 → `useBnSync`
 *  - 悬停快捷评论 / 代码复制 / 批注行测量 → `useBnAnnotations`
 *  - slash 与 [[ 候选构建 → `blocknote-menu.ts`
 *
 * 本组件经 next/dynamic（ssr:false）惰性加载：BlockNote 的编辑包体只进
 * 编辑态的 chunk（three 分包先例，方案 §7.4 的 300KB 预算）。
 */
export interface BlockNoteDocEditorProps {
  content: string;
  onChange: (next: string) => void;
  /** 附件上传的归属文档（D3）：服务端按这篇文档的 edit 档校验。 */
  docId?: string;
  editable?: boolean;
  /** [[ 双链候选（owner 库标题清单，已剔除本文档）。 */
  linkTargets?: Array<{ id: string; title: string }>;
  /** 块旁快捷评论（§5.1 飞书/语雀形态）：comment 档以上才挂。 */
  canComment?: boolean;
  /** @ 候选人（协作成员，服务端下发）。 */
  mentionOptions?: Array<{ id: string; label: string }>;
  /** 块旁浮层的发表通路（DocEditor：POST 评论 + 刷新面板数据源）。 */
  onPostDraft?: (body: string, mentions: string[], draft: CommentAnchorDraft) => Promise<void>;
  /** 已发表评论的块旁淡显行（按块 hint 匹配，与只读路径共用同一份数据）。 */
  inlineComments?: InlineCommentItem[];
  /**
   * 是否画块旁批注行（页边小字）。xl 右页边被右栏占着时传 false——
   * 批注行是 15rem 的页边内容，会和右栏叠在一起；块旁的 brand 点不受影响。
   */
  showMarginNotes?: boolean;
  /** 点击块旁评论行 → 打开底部评论面板看全量。 */
  onOpenComments?: () => void;
  /** 选中一段正文后的评论入口（阶段 2）：草稿 + 选区视口矩形交给 DocEditor 弹就地浮层。 */
  onSelectionComment?: (
    draft: CommentAnchorDraft,
    rect: { top: number; left: number; width: number; height: number },
  ) => void;
  /** 右栏展开时隐藏页边悬停钮，避免与右栏叠在一起（见 DocEditor 注释）。 */
  showMarginActions?: boolean;
}

export function BlockNoteDocEditor({
  content,
  onChange,
  docId,
  editable = true,
  linkTargets,
  canComment = false,
  mentionOptions,
  onPostDraft,
  inlineComments,
  showMarginNotes = true,
  onOpenComments,
  onSelectionComment,
  showMarginActions = true,
}: BlockNoteDocEditorProps) {
  const { resolvedTheme } = useTheme();

  const editor = useBnSync(content, onChange, docId);

  // 富文本查找替换（D2）：装饰器高亮 + 事务替换，快捷键 Cmd/Ctrl+F。
  const find = useBnFind(editor);
  // 代码块行号（D4）：ProseMirror widget，偏好开关只切 CSS 可见性。
  useBnCodeLines(editor);

  // slash 菜单 / [[ 双链候选：纯构建函数，只随编辑器与候选源变化重算。
  const slashGetItems = useMemo(() => buildSlashItems(editor), [editor]);
  const wikiGetItems = useMemo(
    () => buildWikiLinkItems(editor, linkTargets),
    [editor, linkTargets],
  );

  const {
    wrapRef,
    btnRef,
    quickComment,
    copiedBlockId,
    quickComposer,
    setQuickComposer,
    inlineRows,
    handleMouseMove,
    handleMouseLeave,
    copyBlockCode,
    openQuickComposer,
  } = useBnAnnotations({
    content,
    editor,
    canComment,
    postDraft: onPostDraft,
    inlineComments,
  });

  /**
   * 选区评论（C1）：选中一段文字 → 浮出「评论」→ 把引文 + 偏移交给
   * DocEditor 打开面板。seq 由块还原出的 markdown 对位回 span 序列得到，
   * 对不上就传 null（整篇评论），不硬猜。
   */
  const { target: selectionTarget, clear: clearSelection } = useDomSelectionComment({
    rootRef: wrapRef,
    enabled: Boolean(canComment && onSelectionComment),
  });
  const pickSelection = useCallback(
    (target: DomSelectionTarget) => {
      // 方案 B：直接锚到编辑器里的**语义块**（代码块/段落/标题…），
      // 用引用文本 + 块指纹定位，不再换算 span 下标（那会把整篇塌成第 0 块）。
      const hint = blockHintFor(target.blockText);
      const fields = anchorFieldsForSelection(target.blockText, target.start, target.end);
      onSelectionComment?.(
        {
          seq: null,
          blockKind: target.blockKind,
          blockSig: target.blockSig,
          ...(hint ? { hint } : {}),
          ...(fields ?? { quote: target.text }),
        },
        target.rect,
      );
      clearSelection();
    },
    [clearSelection, onSelectionComment],
  );

  return (
    // 沉浸式编辑面（视觉对齐 B 档）：不做"大白纸片"——无卡片边框/背景，
    // 正文直接落在页面底色上，与阅读态视觉连续（点击正文即编辑，光标即入口）。
    // .blocknote-doc class 是 globals.css 覆盖层与 --bn-* 变量的作用域锚点。
    <div
      ref={wrapRef}
      className="blocknote-doc relative mt-4 min-h-[200px]"
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      {find.open ? (
        <DocFindBar
          query={find.query}
          replace={find.replace}
          caseSensitive={find.caseSensitive}
          activeIndex={find.activeIndex}
          total={find.total}
          inputRef={find.inputRef}
          onQueryChange={find.setQuery}
          onReplaceChange={find.setReplace}
          onToggleCase={find.toggleCase}
          onPrev={find.goPrev}
          onNext={find.goNext}
          onReplaceOne={find.replaceOne}
          onReplaceAll={find.replaceAll}
          onClose={find.closeBar}
        />
      ) : null}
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
      {quickComment && canComment && !quickComposer && showMarginActions ? (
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
      {quickComposer && canComment && onPostDraft ? (
        <InlineCommentComposer
          placement={{ mode: "absolute", top: quickComposer.top }}
          anchor={{
            label: quickComposer.draft.blockKind
              ? kindLabel(quickComposer.draft.blockKind)
              : null,
          }}
          mentionOptions={mentionOptions ?? []}
          onSubmit={(body, mentions) =>
            onPostDraft(body, mentions, quickComposer.draft)
          }
          onClose={() => setQuickComposer(null)}
        />
      ) : null}
      {/* 选区评论浮钮（C1）：选中正文里的某一句后出现，与"悬停整块评论"
          互不干扰——前者是选区级，后者是块级。 */}
      <SelectionCommentButton
        target={selectionTarget}
        onPick={pickSelection}
        onDismiss={clearSelection}
      />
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
      {/* 已发表评论的**页边批注**：与只读路径 DocBlock 同一形态——挂在
          wrapper 右缘之外（left-full ml-3 w-60，xl 屏才有页边），与被评论
          块顶对齐，左侧细竖线 + 淡显小字，最多显 2 条 + "还有 N 条"。
          点击打开底部评论面板看全量。absolute 定位不参与 BlockNote 的
          文档流，top 由测量 effect 按 DOM 实测给出；同一 span 的多块按
          hint 分挂，key 不能只用 seq（会同 seq 多行）。 */}
      {showMarginNotes
        ? inlineRows.map((row) => (
            <div
              key={`${row.blockId}-${Math.round(row.top)}`}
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
          ))
        : null}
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
