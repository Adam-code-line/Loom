"use client";

import { useState } from "react";
import { Check, Send } from "lucide-react";

import type { FormBlockT, FormFieldT } from "@/lib/chat/blocks-schema";
import { useBlockContext } from "./block-context";

/**
 * 表单块渲染器：AI 递上来的结构化输入界面。
 *
 * 这是"对话不局限于文本"里**输入**那一半：此前块只能由 AI 输出，
 * 用户除了打字没有别的方式告诉 AI 想要什么。现在 AI 可以递一组选项，
 * 用户点完 → `ask()` → 结果变成一条用户消息回到对话 → AI 接着往下走。
 *
 * 三条刻意的取舍：
 *
 * 1. **状态不回写消息**。填了一半的内容、已提交状态都只存在组件里：
 *    表单是"正在收集"的过程态，写回 `message.content` 会把半成品塞进历史，
 *    也会触发一次保存请求。提交的结果本身会作为一条用户消息落库，那才是需要留存的。
 *
 * 2. **提交 = 发一条用户消息**，不是走 `patch`。用户在表单里填的是**新信息**，
 *    不是对已有内容的修改；让它以用户身份出现，对话上下文才读得通
 *    （"我预算 10 万以内" 是用户说的，不是 AI 说的）。
 *
 * 3. **无对话上下文时降级成只读**。工作台预览 / 分享页拿不到 ask，
 *    此时禁用提交并说明原因——表单在那里没有接收方，能看不能填，
 *    总比让用户填完发现没反应好。
 */
export function FormBlock({ block }: { block: FormBlockT }) {
  const { title, description, fields, submitLabel } = block;
  const ctx = useBlockContext();

  const [values, setValues] = useState<Record<string, string>>(() =>
    initialValues(fields ?? []),
  );
  const [submitted, setSubmitted] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);

  if (!Array.isArray(fields) || fields.length === 0) {
    return (
      <div className="my-3 rounded-xl border border-dashed border-foreground/15 bg-card p-6 text-sm text-muted-foreground">
        {title && <div className="mb-1 font-medium text-foreground">{title}</div>}
        表单没有字段
      </div>
    );
  }

  function submit() {
    const empty = (fields ?? [])
      .filter((f) => f.required && !String(values[f.key] ?? "").trim())
      .map((f) => f.key);
    setMissing(empty);
    if (empty.length > 0) return;

    ctx.ask(formatAnswers(block, fields ?? [], values));
    setSubmitted(true);
  }

  return (
    <div className="my-3 rounded-xl border border-foreground/10 bg-card p-4 shadow-panel">
      {title ? (
        <div className="mb-1 text-sm font-medium text-foreground">{title}</div>
      ) : null}
      {description ? (
        <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
          {description}
        </p>
      ) : null}

      <div className="space-y-3">
        {fields.map((field) => (
          <Field
            key={field.key}
            field={field}
            value={values[field.key] ?? ""}
            invalid={missing.includes(field.key)}
            disabled={submitted || !ctx.canAsk}
            onChange={(next) =>
              setValues((prev) => ({ ...prev, [field.key]: next }))
            }
          />
        ))}
      </div>

      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {submitted
            ? "已提交，回答中…"
            : ctx.canAsk
              ? "提交后会作为一条消息发进对话"
              : "当前环境不支持提交（表单需要在对话里填写）"}
        </span>

        {submitted ? (
          <button
            type="button"
            onClick={() => setSubmitted(false)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition hover:text-foreground"
          >
            重新填写
          </button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={!ctx.canAsk}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-foreground/12 bg-card px-2.5 py-1 text-xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {submitted ? <Check className="size-3" /> : <Send className="size-3" />}
            {submitLabel ?? "提交"}
          </button>
        )}
      </div>
    </div>
  );
}

/** 单个字段的控件。四种类型，够表达绝大多数"要用户补的信息"。 */
function Field({
  field,
  value,
  invalid,
  disabled,
  onChange,
}: {
  field: FormFieldT;
  value: string;
  invalid: boolean;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const control =
    "w-full rounded-lg border border-foreground/12 bg-card px-2.5 py-1.5 text-sm text-foreground shadow-panel outline-none transition placeholder:text-muted-foreground focus:border-primary/60 disabled:opacity-50";

  return (
    <div className="space-y-1.5">
      <label className="flex items-baseline gap-1 text-xs font-medium text-foreground">
        {field.label}
        {field.required ? <span className="text-destructive">*</span> : null}
      </label>

      {field.type === "choice" ? (
        <select
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={`${control} cursor-pointer`}
        >
          <option value="">请选择…</option>
          {(field.options ?? []).map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      ) : field.type === "boolean" ? (
        <label className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            checked={value === "true"}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? "true" : "false")}
            className="size-4 cursor-pointer accent-primary"
          />
          {value === "true" ? "是" : "否"}
        </label>
      ) : (
        <input
          type={field.type === "number" ? "number" : "text"}
          value={value}
          disabled={disabled}
          placeholder={field.placeholder ?? ""}
          onChange={(e) => onChange(e.target.value)}
          className={control}
        />
      )}

      {invalid ? (
        <p className="text-[11px] text-destructive">这一项是必填的</p>
      ) : null}
    </div>
  );
}

/** 初始值：choice 不带预选项，避免"默认选中第一项"把用户的真实意图带偏。 */
function initialValues(fields: FormFieldT[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) out[f.key] = f.type === "boolean" ? "false" : "";
  return out;
}

/**
 * 把答案组织成一条用户消息。
 *
 * 刻意写成"人话"而不是 JSON：这条消息会出现在对话里给用户看，
 * 也会进入模型上下文——模型读"预算：10 万以内"和理解一段 JSON 一样容易，
 * 但用户看到的是自己说过的话。
 */
function formatAnswers(
  block: FormBlockT,
  fields: FormFieldT[],
  values: Record<string, string>,
): string {
  const head = block.title ? `我填写了「${block.title}」：` : "我填写了表单：";
  const lines = fields.map((f) => {
    const raw = String(values[f.key] ?? "").trim();
    const value = f.type === "boolean" ? (raw === "true" ? "是" : "否") : raw || "（未填）";
    return `- ${f.label}：${value}`;
  });
  return `${head}\n${lines.join("\n")}\n请基于这些继续。`;
}
