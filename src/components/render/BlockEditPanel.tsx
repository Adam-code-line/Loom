"use client";

import { useMemo, useState } from "react";
import { Check, X } from "lucide-react";

import { getBlock } from "@/lib/extensions/registry";
import { zodToFields } from "@/lib/schema/inspector-fields";
import { editableProps } from "@/lib/chat/block-patch";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import { FieldControl } from "@/components/workspace/FieldControl";

/**
 * 就地编辑面板（对话与文档共用）。
 *
 * 表单**不是写死的**：从 BlockSpec.schema（Zod）派生，和工作台检视器用的是
 * 同一套 `zodToFields` + `FieldControl`。所以以后新增一个块类型，只要带
 * schema，对话里与文档里的就地编辑就自动都有，不用再写一遍控件。
 *
 * 两个刻意的设计：
 *   - **草稿 + 显式保存**，而不是改一个字就写回。写回会重写正文，
 *     进而触发一次自动保存；逐字保存等于每敲一个键发一次请求，
 *     还会把写了一半的 JSON 塞进历史。
 *   - 保存时提交**整份草稿**而不是只提交改动字段：块的属性是一个整体，
 *     部分更新容易留下"标题改了、旧数据还在"的错位。
 *
 * 这里**不碰存储**：`onSave` 由调用方决定写到哪（对话写回 message.content，
 * 文档写回 document.content），面板只负责"改出一个新 props"。
 */
export function BlockEditPanel({
  block,
  onSave,
  onClose,
  variant = "inline",
}: {
  block: ParsedBlock;
  onSave: (props: Record<string, unknown>) => void;
  onClose: () => void;
  /**
   * `inline`：跟在内容后面（对话里的就地编辑）。
   * `popover`：去掉外边距与边框，由调用方提供浮层卡片——
   * 文档里块可能很长，面板必须锚在块上而不是沉到文末。
   */
  variant?: "inline" | "popover";
}) {
  // 面板每次打开都是新挂载（外层的 editing 切换），所以按挂载时的块内容建草稿即可。
  const [draft, setDraft] = useState<Record<string, unknown>>(
    () => editableProps(block) ?? {},
  );

  const spec = getBlock(block.kind);
  const fields = useMemo(() => (spec ? zodToFields(spec.schema) : []), [spec]);

  const shell =
    variant === "popover"
      ? "p-3"
      : "mt-2 rounded-lg border border-foreground/12 bg-foreground/[0.02] p-3";

  if (fields.length === 0) {
    return (
      <div className={`${shell} text-xs leading-relaxed text-muted-foreground`}>
        这个块没有声明 Zod schema，无法生成编辑表单。为它的 BlockSpec 补上
        <code className="font-mono"> schema </code>
        即可获得就地编辑能力。
      </div>
    );
  }

  return (
    <div className={shell}>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-medium text-foreground">
          编辑{spec?.label ? `「${spec.label}」` : ""}
        </span>
        <code className="font-mono text-[10px] text-muted-foreground">{block.kind}</code>
      </div>

      <div className="space-y-3">
        {fields.map((field) => (
          <FieldControl
            key={field.key}
            field={field}
            value={draft[field.key]}
            onChange={(next) => setDraft((prev) => ({ ...prev, [field.key]: next }))}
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
            onSave(draft);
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
