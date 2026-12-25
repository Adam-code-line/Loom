"use client";

import { useMemo, useState } from "react";

import { editableProps } from "@/lib/chat/block-patch";
import type { PatchBlockFn } from "@/lib/chat/block-patch";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import { getBlock } from "@/lib/extensions/registry";
import { BlockScheduler } from "@/components/render/BlockScheduler";
import { BlockEditPanel } from "@/components/render/BlockEditPanel";
import {
  BlockContextProvider,
  useBlockContext,
  type BlockContextValue,
} from "@/components/render/block-context";

import { AskPanel } from "./AskPanel";
import { BlockActions } from "./BlockActions";

/**
 * 追问引用：把块的**当前版本**拟成一条消息里的引用。
 *
 * 用重新序列化的 payload 而不是围栏原文：就地编辑过的块，历史里的原文
 * 已经过时，引用当前版本才准确（编辑回写 message.content，下一轮模型
 * 看到的就是它，但引用明确指着"这个块"，比"上一条回答"更不易错位）。
 * markdown 块直接贴 source；pending / degraded 没有追问价值，返回 null。
 */
function askQuoteFor(block: ParsedBlock): { label: string; quote: string } | null {
  if (block.kind === "pending" || block.kind === "degraded") {
    return null;
  }
  const spec = getBlock(block.kind);
  const label = spec?.label ?? block.kind;
  if (block.kind === "markdown") {
    return {
      label,
      quote: `引用你上一条回答里的这段内容：\n\n${block.source}`,
    };
  }
  const props = editableProps(block);
  if (!props) return null;
  return {
    label,
    quote: `引用你上一条回答里的这个「${label}」块：\n\n\`\`\`${block.kind}\n${JSON.stringify(props, null, 2)}\n\`\`\``,
  };
}

/**
 * 对话里的一个块：渲染 + 操作条 + 锚定浮层（编辑 / 追问共用）。
 *
 * "面板打开"这个状态放在这一层而不是 BlockActions 里：操作条是绝对定位的
 * 浮层，面板也是浮层（见下），两者与块本体不是同一个容器层级。
 * 编辑与追问互斥——同一个槽位，一次只显示一个。
 */
export function ChatBlock({
  block,
  showActions = true,
}: {
  block: ParsedBlock;
  /**
   * 是否渲染块级悬浮操作条。纯文字回答（整条消息只有一个 markdown 块）时
   * 由气泡层传 false：那一套「追问 / 存为文档」与气泡底部动作行完全重复，
   * 且绝对定位的悬浮条会盖住正文首行。
   */
  showActions?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const canEdit = editableProps(block) !== null;
  const ctx = useBlockContext();
  const askQuote = useMemo(() => askQuoteFor(block), [block]);
  const canAsk = Boolean(ctx.sendFollowUp) && ctx.canAsk && askQuote !== null;
  /**
   * 并排布局只在**实测**放得下时启用（见 lib/chat/aside-layout.ts）：
   * 放不下就退回覆盖式浮层，气泡也不挂 `block-aside`（不左移、不会被裁）。
   */
  const aside = Boolean(ctx.asideRoom);

  return (
    /* 面板（编辑或追问）打开时挂 `block-aside` 标记类：消息气泡层用
       `has-[.block-aside]` 感知它，把气泡整体左移（编辑并排布局，见下）。 */
    <div
      className={
        "group/block relative" + (aside && (editing || asking) ? " block-aside" : "")
      }
    >
      <BlockScheduler block={block} />
      {showActions ? (
        <BlockActions
          block={block}
          editing={editing}
          asking={asking}
          onToggleEdit={
            canEdit
              ? () => {
                  setAsking(false);
                  setEditing((v) => !v);
                }
              : undefined
          }
          onToggleAsk={
            canAsk
              ? () => {
                  setEditing(false);
                  setAsking((v) => !v);
                }
              : undefined
          }
        />
      ) : null}
      {editing || asking ? (
        /* 锚定浮层（方案 docs/01-渲染与块管线/块编辑方案.md §5）：不作为流内元素把后面的内容顶下去。
           并排（仅实测放得下时）：`left-full w-full` 排到块右侧，与块等宽——面板的包含块
           就是块本身，等宽自动成立；气泡层同时左移（`block-aside`）。
           放不下：覆盖在块右下（与文档页 DocBlock 同款），不移动气泡。 */
        <div
          className={`panel-pop absolute z-30 max-h-[min(70vh,32rem)] overflow-y-auto overscroll-contain rounded-xl border border-foreground/12 bg-card shadow-panel-lg ${
            aside
              ? "left-full right-auto top-0 ml-6 w-full"
              : "right-0 top-9 w-[min(22rem,calc(100vw-2.5rem))]"
          }`}
        >
          {editing ? (
            <BlockEditor block={block} onClose={() => setEditing(false)} />
          ) : (
            <AskPanel
              quote={askQuote!.quote}
              quoteLabel={askQuote!.label}
              busy={!ctx.canAsk}
              onSend={(prompt) => ctx.sendFollowUp?.(prompt)}
              onClose={() => setAsking(false)}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 对话里的编辑面板：表单本体在 `render/BlockEditPanel`（文档页共用），
 * 这一层只负责把"保存"接到消息的 patch 上——写回 `message.content`。
 * 容器（上面那个 div）已经给了卡片样式，这里用 popover 变体去掉内边距外壳。
 */
function BlockEditor({ block, onClose }: { block: ParsedBlock; onClose: () => void }) {
  const ctx = useBlockContext();
  return (
    <BlockEditPanel
      variant="popover"
      block={block}
      onClose={onClose}
      onSave={(props) => ctx.patch(block.id, props)}
    />
  );
}

/**
 * 给一条消息里的块补上"能改自己"的上下文。
 *
 * 父级（ChatPanel）只提供 ask——它与消息无关。patch 必须知道自己在哪条
 * 消息里（块 id 的偏移是相对该消息的），所以气泡这一层再包一层 Provider，
 * 把 messageId 绑进闭包，渲染器拿到的 patch 就只需要 (blockId, props)。
 */
export function MessageBlockContext({
  messageId,
  onPatchBlock,
  streaming,
  children,
}: {
  messageId: string;
  onPatchBlock?: PatchBlockFn;
  /** 这条消息是否还在生成。缺省继承面板级状态。 */
  streaming?: boolean;
  children: React.ReactNode;
}) {
  const parent = useBlockContext();
  const value = useMemo<BlockContextValue>(
    () => ({
      ...parent,
      messageId,
      patch: (blockId, props) => onPatchBlock?.(messageId, blockId, props),
      canPatch: Boolean(onPatchBlock),
      streaming: streaming ?? parent.streaming,
    }),
    [parent, onPatchBlock, messageId, streaming],
  );
  return <BlockContextProvider value={value}>{children}</BlockContextProvider>;
}
