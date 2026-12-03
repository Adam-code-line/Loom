"use client";

import { useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { FieldDef } from "@/lib/schema/inspector-fields";
import { readFieldValue } from "@/lib/schema/inspector-fields";
import { cn } from "@/lib/utils";

/**
 * 检视器字段控件：把 FieldDef 渲染成具体输入控件。
 *
 * 递归处理数组：数组元素若是 object，就继续用 FieldControl 渲染它的字段组，
 * 因此 footer.columns[].links[] 这种两层嵌套在检视器里也能逐项编辑，无需额外代码。
 */

const CONTROL_CLASS =
  "w-full rounded-lg border border-foreground/12 bg-card px-2.5 py-1.5 text-sm text-foreground shadow-panel outline-none transition placeholder:text-muted-foreground focus:border-primary/60";

/** 数组项标题：优先取语义化字段，否则退化为序号。 */
function itemTitle(item: unknown, index: number): string {
  if (item && typeof item === "object") {
    const obj = item as Record<string, unknown>;
    for (const key of ["title", "label", "question", "name", "value", "text"]) {
      const v = obj[key];
      if (typeof v === "string" && v.trim()) return v.trim().slice(0, 28);
    }
  }
  return `第 ${index + 1} 项`;
}

export function FieldControl({
  field,
  value,
  onChange,
}: {
  field: FieldDef;
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label className="text-xs font-medium text-foreground">
          {field.label}
        </label>
        {field.optional ? (
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
            可留空
          </span>
        ) : null}
      </div>

      <FieldInput field={field} value={value} onChange={onChange} />

      {field.hint && field.hint.length <= 90 ? (
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {field.hint}
        </p>
      ) : null}
    </div>
  );
}

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: FieldDef;
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  switch (field.kind) {
    case "textarea":
      return (
        <textarea
          value={typeof value === "string" ? value : ""}
          onChange={(e) =>
            // 清空 = 删字段（可选时）：编辑面板靠 diffProps 判断"真改过"，
            // 可选字段从"不存在"被用户清成空串也会算改过并写回 ""——
            // 还原成 undefined 才等于"没动"。
            onChange(e.target.value === "" && field.optional ? undefined : e.target.value)
          }
          rows={10}
          className={cn(CONTROL_CLASS, "resize-y leading-relaxed")}
        />
      );

    case "number": {
      const hasValue = typeof value === "number" && Number.isFinite(value);
      return (
        <input
          type="number"
          // 缺失的可选字段显示**空**而不是 0：0 是真值，写回去就是幽灵默认值
          // （scale: 0 会让 3D 对象消失）。保存前的 schema 校验是兜底，这里是源头。
          value={hasValue ? value : ""}
          min={field.min}
          max={field.max}
          step={field.step}
          onChange={(e) => {
            if (e.target.value === "") {
              onChange(undefined);
              return;
            }
            const next = Number(e.target.value);
            onChange(Number.isFinite(next) ? next : 0);
          }}
          className={CONTROL_CLASS}
        />
      );
    }

    case "boolean":
      return (
        <button
          type="button"
          role="switch"
          aria-checked={Boolean(value)}
          onClick={() => onChange(!value)}
          className={cn(
            "inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-foreground/12 transition",
            value ? "bg-primary" : "bg-muted",
          )}
        >
          <span
            className={cn(
              "block size-4 rounded-full bg-white shadow-panel transition-transform",
              value ? "translate-x-6" : "translate-x-1",
            )}
          />
        </button>
      );

    case "enum":
      return (
        <Select
          value={typeof value === "string" && value !== "" ? value : undefined}
          onValueChange={onChange}
        >
          <SelectTrigger className={cn(CONTROL_CLASS, "justify-between text-left")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(field.options ?? []).map((opt) => (
              <SelectItem key={opt} value={opt}>
                {opt}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );

    case "literal":
      return (
        <span className="inline-flex rounded-lg border border-foreground/10 bg-muted px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
          {String(field.defaultValue ?? "")}
        </span>
      );

    case "array":
      return (
        <ArrayControl
          field={field}
          items={Array.isArray(value) ? (value as unknown[]) : []}
          onChange={onChange}
        />
      );

    case "json":
      return <JsonControl value={value} onChange={onChange} />;

    default:
      return (
        <input
          type="text"
          value={typeof value === "string" ? value : ""}
          onChange={(e) =>
            onChange(e.target.value === "" && field.optional ? undefined : e.target.value)
          }
          className={CONTROL_CLASS}
        />
      );
  }
}

/* ----------------------- 数组 ----------------------- */

function ArrayControl({
  field,
  items,
  onChange,
}: {
  field: FieldDef;
  items: unknown[];
  onChange: (next: unknown) => void;
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(0);
  const isObjectArray = (field.itemFields?.length ?? 0) > 0;

  function updateItem(index: number, patch: unknown) {
    onChange(items.map((item, i) => (i === index ? patch : item)));
  }

  function removeItem(index: number) {
    onChange(items.filter((_, i) => i !== index));
    setOpenIndex((prev) => (prev === index ? null : prev));
  }

  function addItem() {
    const empty = isObjectArray
      ? Object.fromEntries(
          (field.itemFields ?? [])
            // 只预填**必填**或带真默认值的字段；可选无默认的留缺失——
            // readFieldValue 会给 number 编造 min??0、给字符串编造 ""，
            // 全量预填等于把幽灵默认值写进新增项（scale:0、opacity:0 那类）。
            .filter((f) => !f.optional || f.defaultValue !== undefined)
            .map((f) => [f.key, readFieldValue({}, f)]),
        )
      : field.itemKind === "number"
        ? 0
        : "";
    onChange([...items, empty]);
    setOpenIndex(items.length);
  }

  return (
    <div className="space-y-2">
      {items.map((item, index) => {
        const open = openIndex === index;
        return (
          <div
            key={index}
            className="overflow-hidden rounded-lg border border-foreground/10 bg-card shadow-panel"
          >
            <div className="flex items-center gap-1 pr-1">
              <button
                type="button"
                onClick={() => setOpenIndex(open ? null : index)}
                className="flex flex-1 items-center gap-1.5 px-2.5 py-2 text-left text-xs text-foreground transition hover:bg-muted/60"
              >
                <ChevronDown
                  className={cn(
                    "size-3.5 shrink-0 text-muted-foreground transition-transform",
                    open ? "" : "-rotate-90",
                  )}
                />
                <span className="truncate">{itemTitle(item, index)}</span>
              </button>
              <button
                type="button"
                onClick={() => removeItem(index)}
                title="删除这一项"
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>

            {open ? (
              <div className="space-y-3 border-t border-foreground/[0.07] bg-muted/30 p-3">
                {isObjectArray ? (
                  (field.itemFields ?? []).map((sub) => (
                    <FieldControl
                      key={sub.key}
                      field={sub}
                      value={
                        item && typeof item === "object"
                          ? (item as Record<string, unknown>)[sub.key]
                          : undefined
                      }
                      onChange={(next) =>
                        updateItem(index, {
                          ...(item as Record<string, unknown>),
                          [sub.key]: next,
                        })
                      }
                    />
                  ))
                ) : (
                  <FieldControl
                    field={{
                      ...field,
                      key: "value",
                      label: "值",
                      // itemKind 为 json 时（数组元素是 record / 任意结构）
                      // 必须给 JSON 控件：退回 string 会把整项显示成一个空输入框。
                      kind:
                        field.itemKind === "json"
                          ? "json"
                          : field.itemKind === "number"
                            ? "number"
                            : "string",
                      optional: false,
                    }}
                    value={item}
                    onChange={(next) => updateItem(index, next)}
                  />
                )}
              </div>
            ) : null}
          </div>
        );
      })}

      <button
        type="button"
        onClick={addItem}
        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-foreground/15 px-3 py-2 text-xs text-muted-foreground transition hover:border-foreground/30 hover:text-foreground"
      >
        <Plus className="size-3.5" />
        添加一项
      </button>
    </div>
  );
}

/* ----------------------- JSON 兜底 ----------------------- */

function JsonControl({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  const [draft, setDraft] = useState(() => JSON.stringify(value ?? null, null, 2));
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-1">
      <textarea
        value={draft}
        rows={4}
        spellCheck={false}
        onChange={(e) => {
          setDraft(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            setError(null);
          } catch {
            setError("JSON 格式有误，修改尚未生效");
          }
        }}
        className={cn(
          CONTROL_CLASS,
          "resize-y font-mono text-xs leading-relaxed",
          error ? "border-destructive/60" : "",
        )}
      />
      {error ? (
        <p className="text-[11px] text-destructive">{error}</p>
      ) : null}
    </div>
  );
}
