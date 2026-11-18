"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, MessageSquareText, X } from "lucide-react";

import { getBlock } from "@/lib/extensions/registry";
import { zodToFields } from "@/lib/schema/inspector-fields";
import { diffProps, editableProps } from "@/lib/chat/block-patch";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import { PREF_FIELDS, parseBlockKindPref } from "@/lib/preferences/block-defaults";
import { blockPrefScope, usePref, usePrefsStore } from "@/lib/preferences/store";
import { FieldControl } from "@/components/workspace/FieldControl";
import { clearSelection } from "./canvas-selection";

/**
 * 就地编辑面板（对话与文档共用）。
 *
 * 表单**不是写死的**：从 BlockSpec 的 schema 派生，和工作台检视器用的是
 * 同一套 `zodToFields` + `FieldControl`。所以以后新增一个块类型，只要带
 * schema，对话里与文档里的就地编辑就自动都有，不用再写一遍控件。
 *
 * 表单来源三级（docs/块编辑方案.md §3，P1）：
 *   1. `spec.edit`——自定义编辑器完全接管（canvas 的标注列表这类跨条目
 *      重组形态，自动表单表达不了）；
 *   2. `spec.editSchema`——收窄的可编辑面（scene3d 只留正交字段），未声明
 *      回退全量 schema。"schema 是 AI 的界面，editSchema 才是人的界面"；
 *   3. 全量 schema——chart/table/form 这类数据本就是用户的块。
 *   收窄或接管的块在底部显示 `editHint`：结构性的修改引导去追问。
 *
 * 两个刻意的设计：
 *   - **草稿 + 显式保存**，而不是改一个字就写回。写回会重写正文，
 *     进而触发一次自动保存；逐字保存等于每敲一个键发一次请求，
 *     还会把写了一半的 JSON 塞进历史。
 *   - 保存时先做**两道闸**（方案 §4）：
 *     ① `spec.schema.safeParse(draft)`——schema 本来就是"内容层"（不含
 *     kind/id），校验失败就把违规字段标红、不回写，消灭"写坏 → 整块退化
 *     成源码"这一类问题；② `diffProps`——只提交真正改过的字段，表单控件
 *     对缺失可选字段显示的占位值（0 / 空串）不会被灌回 payload。
 *     校验始终用**全量 schema**：editSchema 只决定表单长什么样，
 *     写回的数据必须仍满足产出契约。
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
  // original 留一份挂载时的快照：保存时 diffProps 用它判定"哪些字段真的被改过"。
  const original = useMemo(() => editableProps(block) ?? {}, [block]);
  const [draft, setDraft] = useState<Record<string, unknown>>(() => ({ ...original }));
  /** 保存被 schema 拒绝时的字段级报错（key → 首条消息）；改动任一字段即清空。 */
  const [errors, setErrors] = useState<Record<string, string>>({});

  const spec = getBlock(block.kind);
  // 「设为默认」（块个性化方案 §5.1）：把当前块 payload 里与偏好面相交的
  // 字段写进 block:<kind> 偏好——用户看着真实块调好样式，一键全局生效。
  // 只有声明了偏好字段的块类型显示（canvas/scene3d 的 payload 是纯数据，
  // 没有可固化字段，它们的通道是色板与结构偏好，在设置页编辑）。
  const prefFields = PREF_FIELDS[block.kind];
  const existingPref = parseBlockKindPref(usePref(blockPrefScope(block.kind)));
  const setPref = usePrefsStore((s) => s.setPref);
  const [savedDefault, setSavedDefault] = useState(false);
  // 表单来源：自定义编辑器 > editSchema > 全量 schema（校验恒用全量，见 §4 注释）。
  const CustomEditor = spec?.edit;
  const fields = useMemo(
    () => (spec ? zodToFields(spec.editSchema ?? spec.schema) : []),
    [spec],
  );

  // 面板关闭（卸载）时清掉该块的图元选中态——否则画布上的品牌色高亮会滞留。
  useEffect(() => {
    if (!block.id) return;
    return () => clearSelection(block.id);
  }, [block.id]);

  function update(key: string, next: unknown) {
    setDraft((prev) => ({ ...prev, [key]: next }));
    setErrors((prev) => {
      // 改动任一字段即清对应报错。委托编辑的报错键是 `props.${field}`
      //（见 ComponentBlockEditor），用户改内层字段时写回的是顶层 key "props"
      // ——所以除精确键外，还要清掉以 `key.` 为前缀的嵌套键。
      const keys = Object.keys(prev).filter(
        (k) => k === key || k.startsWith(`${key}.`),
      );
      if (keys.length === 0) return prev;
      const next = { ...prev };
      for (const k of keys) delete next[k];
      return next;
    });
  }

  async function setAsDefault() {
    if (!prefFields?.length) return;
    // 取**当前完整样式**与偏好面的交集（不是 diff）：§5.1 的语义是"这套
    // 样式"成为默认——用户可能只改了图表类型，但轴键的当前值也是他要的。
    const defaults: Record<string, unknown> = {};
    for (const f of prefFields) {
      if (draft[f] !== undefined) defaults[f] = draft[f];
    }
    if (Object.keys(defaults).length === 0) return;
    // 保留既有的 palette/structural，只更新 defaults（不同入口各管一段）。
    await setPref(blockPrefScope(block.kind), {
      ...(existingPref ?? {}),
      defaults,
      enabled: true,
    });
    setSavedDefault(true);
  }

  function save() {
    if (!spec) return onClose();
    // 闸 ②：没有实质改动就不写回——写回等价内容也会让整条消息的块重解析。
    const diff = diffProps(original, draft);
    if (Object.keys(diff).length === 0) return onClose();
    // 闸 ①：schema 校验。校验对象是**完整 draft** 而不是 diff——diff 只是
    // 增量，拿它校验会因缺必填字段误报；draft 是"原 payload + 改动"，
    // 与 patch 合并后的结果一致，校验它才对。
    const parsed = spec.schema.safeParse(draft);
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "");
        if (!next[key]) next[key] = issue.message;
      }
      setErrors(next);
      return;
    }
    // 闸 ③（可选）：spec.editValidate——schema 拦不住的"语义层"校验。
    // 目前只有 component 的委托编辑在用：props 在产出 schema 里是
    // z.record(z.any())，任何内层值都能过，但写回去会被目标块的 schema
    // 拒绝、整块退化成源码。报错键约定 `props.${field}`，与委托编辑器的
    // 展示位对齐（见 ComponentBlockEditor）。
    const extra = spec.editValidate?.(draft) ?? null;
    if (extra && Object.keys(extra).length > 0) {
      setErrors((prev) => ({ ...prev, ...extra }));
      return;
    }
    onSave(diff);
    onClose();
  }

  const shell =
    variant === "popover"
      ? "p-3"
      : "mt-2 rounded-lg border border-foreground/12 bg-foreground/[0.02] p-3";

  // 没有任何表单来源（无 schema 且无自定义编辑器）才显示无法编辑的空态。
  if (!CustomEditor && fields.length === 0) {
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

      {CustomEditor ? (
        <CustomEditor
          draft={draft}
          setField={update}
          errors={errors}
          blockId={block.id}
        />
      ) : (
        <div className="space-y-3">
          {fields.map((field) => (
            <div key={field.key}>
              <FieldControl
                field={field}
                value={draft[field.key]}
                onChange={(next) => update(field.key, next)}
              />
              {errors[field.key] ? (
                <p className="mt-1 text-[11px] text-destructive">{errors[field.key]}</p>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {Object.keys(errors).length > 0 ? (
        <p className="mt-3 text-[11px] text-destructive">
          有 {Object.keys(errors).length} 个字段未通过校验，修改后才能保存（原文不会被写坏）。
        </p>
      ) : null}

      {spec?.editHint ? (
        <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
          <MessageSquareText className="mt-0.5 size-3 shrink-0" />
          {spec.editHint}
        </p>
      ) : null}

      <div className="mt-3 flex items-center justify-between gap-2">
        {prefFields?.length ? (
          <button
            type="button"
            onClick={() => void setAsDefault()}
            disabled={savedDefault}
            title="此后 AI 产出的同类块会优先采用这套取参（已有手动编辑的块不受影响）"
            className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs transition ${
              savedDefault
                ? "text-brand"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Check className="size-3" />
            {savedDefault ? "已设为此类块的默认" : "把这套样式设为此类块的默认"}
          </button>
        ) : (
          <span />
        )}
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
          onClick={save}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-xs font-medium text-foreground shadow-panel transition hover:border-foreground/25"
        >
          <Check className="size-3" />
          保存
        </button>
      </div>
    </div>
  );
}
