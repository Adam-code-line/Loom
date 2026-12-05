"use client";

import { useState } from "react";
import { Check, ChevronDown, Code2 } from "lucide-react";

import { setCodeBlockPrefs, useCodeBlockPrefs } from "@/lib/code-block-prefs";

/**
 * 代码块阅读偏好菜单（D4）。
 *
 * 只读视角也显示：行号/换行是"读"的偏好，不是编辑动作。默认行号开、
 * 换行关；切换立刻作用于当前文档、对话流以及之后打开的所有代码块。
 */
export function CodeBlockPrefsMenu() {
  const prefs = useCodeBlockPrefs();
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        title="代码块显示"
        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-2xs font-medium transition ${
          prefs.wrap || !prefs.lineNumbers
            ? "border-brand/40 bg-brand/[0.06] text-foreground"
            : "border-foreground/12 bg-card text-muted-foreground shadow-panel hover:border-foreground/25 hover:text-foreground"
        }`}
      >
        <Code2 className="size-3" />
        代码
        <ChevronDown className="size-3" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="代码块显示设置"
          className="panel-pop absolute right-0 top-8 z-30 w-56 rounded-lg border border-foreground/12 bg-card py-1 shadow-panel-lg"
          onMouseLeave={() => setOpen(false)}
        >
          <p className="px-3 pb-1 pt-0.5 text-3xs text-muted-foreground/70">
            代码块显示（全站记忆）
          </p>
          <PrefRow
            checked={prefs.lineNumbers}
            label="显示行号"
            hint="每行左侧显示序号（不写入 markdown）"
            onToggle={() => setCodeBlockPrefs({ lineNumbers: !prefs.lineNumbers })}
          />
          <PrefRow
            checked={prefs.wrap}
            label="自动换行"
            hint="长行折行，不再横向滚动"
            onToggle={() => setCodeBlockPrefs({ wrap: !prefs.wrap })}
          />
        </div>
      ) : null}
    </div>
  );
}

function PrefRow({
  checked,
  label,
  hint,
  onToggle,
}: {
  checked: boolean;
  label: string;
  hint: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      onClick={onToggle}
      className="flex w-full items-start gap-2 px-3 py-1.5 text-left transition hover:bg-foreground/[0.04]"
    >
      <span
        className={`mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm border ${
          checked ? "border-brand bg-brand text-background" : "border-foreground/25"
        }`}
        aria-hidden="true"
      >
        {checked ? <Check className="size-2.5" /> : null}
      </span>
      <span className="min-w-0">
        <span className="block text-xs text-foreground">{label}</span>
        <span className="block text-3xs leading-relaxed text-muted-foreground/70">{hint}</span>
      </span>
    </button>
  );
}
