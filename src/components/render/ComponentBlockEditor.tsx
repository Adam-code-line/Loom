"use client";

import { getBlock } from "@/lib/extensions/registry";
import { zodToFields } from "@/lib/schema/inspector-fields";
import type { CustomBlockEditorProps } from "@/lib/extensions/types";
import { FieldControl } from "@/components/workspace/FieldControl";

/**
 * component 块的委托编辑器（docs/01-渲染与块管线/块编辑方案.md §3）。
 *
 * component 块自己只有两个协议字段：blockKind（指向哪个已注册组件）和
 * props（交给目标渲染器的 payload）。这两个字段**都不该以原始形态给用户改**：
 *
 *   - blockKind 改了等于把整块换成另一个组件——结构修改，走追问；
 *   - props 的正确编辑面是**目标块的 editSchema**（P1 已把各块收窄到
 *     正交字段），而不是一份裸 JSON。
 *
 * 所以这里的策略是"借面板、借表单、借校验"：
 *   1. 按 draft.blockKind 找到目标 spec，用目标块的 editSchema（或其自带
 *      自定义编辑器，如 canvas 的标注列表）渲染 draft.props 的表单；
 *   2. 内层改动经 setField("props", 整组替换) 写回，面板的 diff / safeParse
 *      照常工作；
 *   3. 保存闸门由 `validateComponentDraft` 追加目标块的全量 schema 校验——
 *      component 产出 schema 的 props 是 z.record(z.any())，拦不住会写坏
 *      内层的值，必须在闸门里对齐目标块的产出契约。
 *
 * 改不了的东西（原则：改了会出问题或没必要改的不给改）：
 *   - blockKind（只读展示）；未注册的组件压根不给编辑入口（editableProps
 *     返回 null）；组件嵌套组件不支持就地编辑，引导走追问。
 */

/** 保存闸门的追加校验：blockKind 必须已注册，props 必须过目标块的全量 schema。 */
export function validateComponentDraft(
  draft: Record<string, unknown>,
): Record<string, string> | null {
  const blockKind = typeof draft.blockKind === "string" ? draft.blockKind : "";
  const target = getBlock(blockKind);
  if (!target) {
    return { blockKind: `未注册的组件：${blockKind || "（空）"}` };
  }
  const parsed = target.schema.safeParse(draft.props ?? {});
  if (parsed.success) return null;
  const out: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    // 键约定：props.${字段}——委托编辑器按它把报错显示在对应控件下方。
    const key = `props.${String(issue.path[0] ?? "")}`;
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

export function ComponentBlockEditor({ draft, setField, errors, blockId }: CustomBlockEditorProps) {
  const blockKind = typeof draft.blockKind === "string" ? draft.blockKind : "";
  const target = getBlock(blockKind);

  if (!target) {
    return (
      <p className="text-xs leading-relaxed text-muted-foreground">
        未注册的组件（{blockKind || "blockKind 为空"}），无法编辑。在
        <code className="mx-1 font-mono">src/extensions/blocks/</code>
        下注册同名 BlockSpec 后再试。
      </p>
    );
  }

  // 组件套组件：内层还是一层委托，就地编辑表达不了这种嵌套——交给追问。
  if (target.kind === "component") {
    return (
      <p className="text-xs leading-relaxed text-muted-foreground">
        组件嵌套组件不支持就地编辑——请用块工具条的「追问」让 AI 调整。
      </p>
    );
  }

  const inner = (draft.props ?? {}) as Record<string, unknown>;
  const setInner = (key: string, next: unknown) =>
    setField("props", { ...inner, [key]: next });

  // 目标块自带自定义编辑器（如 canvas 的标注列表）——直接复用，草稿与
  // 写回都切到内层。
  const TargetEditor = target.edit;

  return (
    <div className="space-y-3">
      <p className="text-2xs text-muted-foreground">
        组件 <code className="font-mono">{blockKind}</code>（{target.label}）
        ——下面编辑它的内容；组件类型本身不可改（改了等于整个换组件，请走追问）。
      </p>

      {TargetEditor ? (
        <TargetEditor draft={inner} setField={setInner} errors={errors} blockId={blockId} />
      ) : (
        <div className="space-y-3">
          {zodToFields(target.editSchema ?? target.schema).map((field) => (
            <div key={field.key}>
              <FieldControl
                field={field}
                value={inner[field.key]}
                onChange={(next) => setInner(field.key, next)}
              />
              {errors?.[`props.${field.key}`] ? (
                <p className="mt-1 text-2xs text-destructive">
                  {errors[`props.${field.key}`]}
                </p>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {target.editHint ? (
        <p className="text-2xs leading-relaxed text-muted-foreground">{target.editHint}</p>
      ) : null}
    </div>
  );
}
