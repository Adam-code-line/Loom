"use client";

import { useMemo, useState } from "react";
import { Check, X } from "lucide-react";

import { getBlock } from "@/lib/extensions/registry";
import { zodToFields } from "@/lib/schema/inspector-fields";
import { editableProps } from "@/lib/chat/block-patch";
import type { PatchBlockFn } from "@/lib/chat/block-patch";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import { BlockScheduler } from "@/components/render/BlockScheduler";
import {
  BlockContextProvider,
  useBlockContext,
  type BlockContextValue,
} from "@/components/render/block-context";
import { FieldControl } from "@/components/workspace/FieldControl";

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
 * 就地编辑面板。
 *
 * 表单**不是写死的**：从 BlockSpec.schema（Zod）派生，和工作台检视器用的是
 * 同一套 `zodToFields` + `FieldControl`。所以以后新增一个块类型，只要带
 * schema，对话里的就地编辑就自动有了，不用再写一遍控件。
 *
 * 两个刻意的设计：
 *   - **草稿 + 显式保存**，而不是改一个字就写回。写回会重写消息原文，
 *     进而触发一次自动保存 POST；逐字保存等于每敲一个键发一次请求，
 *     还会把写了一半的 JSON 塞进历史。
 *   - 保存时提交**整份草稿**而不是只提交改动字段：块的属性是一个整体，
 *     部分更新容易留下"标题改了、旧数据还在"的错位。
 */
function BlockEditor({
  block,
  onClose,
}: {
  block: ParsedBlock;
  onClose: () => void;
}) {
  const ctx = useBlockContext();
  // 面板每次打开都是新挂载（editing 切换），所以按挂载时的块内容建草稿即可。
  const [draft, setDraft] = useState<Record<string, unknown>>(
    () => editableProps(block) ?? {},
  );

  const spec = getBlock(block.kind);
  const fields = useMemo(() => (spec ? zodToFields(spec.schema) : []), [spec]);

  if (fields.length === 0) {
    return (
      <div className="mt-2 rounded-lg border border-dashed border-foreground/15 p-3 text-xs leading-relaxed text-muted-foreground">
        这个块没有声明 Zod schema，无法生成编辑表单。为它的 BlockSpec 补上
        <code className="font-mono"> schema </code>
        即可获得就地编辑能力。
      </div>
    );
  }

  return (
    <div className="mt-2 rounded-lg border border-foreground/12 bg-foreground/[0.02] p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-medium text-foreground">
          编辑{spec?.label ? `「${spec.label}」` : ""}
        </span>
        <code className="font-mono text-[10px] text-muted-foreground">
          {block.kind}
        </code>
      </div>

      <div className="space-y-3">
        {fields.map((field) => (
          <FieldControl
            key={field.key}
            field={field}
            value={draft[field.key]}
            onChange={(next) =>
              setDraft((prev) => ({ ...prev, [field.key]: next }))
            }
          />
        ))}
      </div>

      <div className="mt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition hover:text-foreground"
        >
          <X className="size-3" />
          取消
        </button>
        <button
          type="button"
          onClick={() => {
            ctx.patch(block.id, draft);
            onClose();
          }}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-xs font-medium text-foreground shadow-panel transition hover:border-foreground/25"
        >
          <Check className="size-3" />
          保存
        </button>
      </div>
    </div>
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
  children,
}: {
  messageId: string;
  onPatchBlock?: PatchBlockFn;
  children: React.ReactNode;
}) {
  const parent = useBlockContext();
  const value = useMemo<BlockContextValue>(
    () => ({
      ...parent,
      patch: (blockId, props) => onPatchBlock?.(messageId, blockId, props),
      canPatch: Boolean(onPatchBlock),
    }),
    [parent, onPatchBlock, messageId],
  );
  return <BlockContextProvider value={value}>{children}</BlockContextProvider>;
}
