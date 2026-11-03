"use client";

import { useMemo, useState } from "react";

import { editableProps } from "@/lib/chat/block-patch";
import type { PatchBlockFn } from "@/lib/chat/block-patch";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import { BlockScheduler } from "@/components/render/BlockScheduler";
import { BlockEditPanel } from "@/components/render/BlockEditPanel";
import {
  BlockContextProvider,
  useBlockContext,
  type BlockContextValue,
} from "@/components/render/block-context";

import { BlockActions } from "./BlockActions";

/**
 * 对话里的一个块：渲染 + 操作条 + 就地编辑面板。
 *
 * "编辑中"这个状态放在这一层而不是 BlockActions 里：操作条是绝对定位的浮层，
 * 编辑面板必须落在消息流里（会把后面的内容顶下去），两者不是同一个容器。
 */
export function ChatBlock({ block }: { block: ParsedBlock }) {
  const [editing, setEditing] = useState(false);
  const canEdit = editableProps(block) !== null;

  return (
    <div className="group/block relative">
      <BlockScheduler block={block} />
      <BlockActions
        block={block}
        editing={editing}
        onToggleEdit={canEdit ? () => setEditing((v) => !v) : undefined}
      />
      {editing ? (
        <BlockEditor block={block} onClose={() => setEditing(false)} />
      ) : null}
    </div>
  );
}

/**
 * 对话里的编辑面板：表单本体在 `render/BlockEditPanel`（文档页共用），
 * 这一层只负责把"保存"接到消息的 patch 上——写回 `message.content`。
 */
function BlockEditor({ block, onClose }: { block: ParsedBlock; onClose: () => void }) {
  const ctx = useBlockContext();
  return (
    <BlockEditPanel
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
      patch: (blockId, props) => onPatchBlock?.(messageId, blockId, props),
      canPatch: Boolean(onPatchBlock),
      streaming: streaming ?? parent.streaming,
    }),
    [parent, onPatchBlock, messageId, streaming],
  );
  return <BlockContextProvider value={value}>{children}</BlockContextProvider>;
}
