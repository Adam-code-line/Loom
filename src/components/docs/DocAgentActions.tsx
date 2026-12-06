"use client";

import { useState } from "react";
import { Link2, Loader2, Sparkles, Stethoscope } from "lucide-react";

import type { TaskKind } from "@/lib/agent/types";

/**
 * 文档页内联 Agent 动作（优化建议 §4.2，B3）。
 *
 * 把整理动作下沉到"上下文发生处"：读这篇文档时，直接体检 / 补双链 / 生成摘要，
 * 不用先切到任务台再选文档。动作只是派任务（scope.docIds 收窄到本篇），
 * 产出仍是待签收提案——不绕过提案制。
 *
 * 用 custom 承载"摘要 / 补链"：B3 起 custom 也允许 propose_*，正好复用。
 */

interface Action {
  key: string;
  label: string;
  icon: typeof Stethoscope;
  kind: TaskKind;
  goal?: string;
}

export function DocAgentActions({ docId }: { docId: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const actions: Action[] = [
    {
      key: "lint",
      label: "后台体检",
      icon: Stethoscope,
      kind: "lint_audit",
    },
    {
      key: "links",
      label: "后台补链",
      icon: Link2,
      kind: "custom",
      goal: `为文档 ${docId} 找 2–5 个真正相关的文档，用 propose_links 建议在文末「## 相关主题」补 [[双链]]；不要改动正文其他部分，相关度不够就不提。`,
    },
    {
      key: "summary",
      label: "后台摘要",
      icon: Sparkles,
      kind: "custom",
      goal: `为文档 ${docId} 写一段 3–5 句的摘要，用 propose_edit 把它作为文首的引用块并入（保留原文不动），标题不变。`,
    },
  ];

  async function run(action: Action) {
    setBusy(action.key);
    setNotice(null);
    try {
      const res = await fetch("/api/agent/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: action.kind,
          ...(action.goal ? { goal: action.goal } : {}),
          scope: { docIds: [docId] },
          source: "doc",
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setNotice("已派发，完成后到工作台签收提案。");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "派发失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <span className="text-3xs uppercase tracking-wider text-muted-foreground/70">
        后台 Agent
      </span>
      {actions.map((action) => {
        const Icon = action.icon;
        return (
          <button
            key={action.key}
            type="button"
            disabled={busy !== null}
            title="派发到后台执行，产出以提案形式待签收"
            onClick={() => void run(action)}
            className="inline-flex items-center gap-1 rounded-lg border border-foreground/12 bg-card px-2 py-1 text-2xs text-muted-foreground shadow-panel transition hover:border-brand/40 hover:text-brand disabled:cursor-wait disabled:opacity-60"
          >
            {busy === action.key ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Icon className="size-3" />
            )}
            {action.label}
          </button>
        );
      })}
      <span className="text-3xs text-muted-foreground/70">完成后去工作台签收</span>
      {notice ? <span className="text-3xs text-muted-foreground">{notice}</span> : null}
    </div>
  );
}
