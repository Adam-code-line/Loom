"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Loader2, RefreshCw, Sparkles } from "lucide-react";

import type { DocSemantics } from "@/lib/documents/types";

/**
 * 文档语义面板（docs/上下文系统设计.md §3.2，P0）。
 *
 * 展示 AI 生成的 summary / aiTags / docKind，三者都可人工改（改了就停止自动覆盖），
 * 还有"重新生成"按钮（清 semanticsHash → 后台立即重跑）。
 *
 * 静默原则：生成在服务端异步跑，这里**不弹 toast、不阻塞编辑**——
 * "重新生成"后轮询 GET 等哈希变化，变化了就 router.refresh() 换新数据；
 * 轮询超时（30s）就静默放弃，用户下次进页面自然能看到。
 */

const KIND_LABELS: Record<string, string> = {
  "": "未分类",
  note: "随手记",
  plan: "计划",
  analysis: "分析",
  reference: "资料",
  session: "会话整理",
};

const KIND_OPTIONS = ["", "note", "plan", "analysis", "reference", "session"] as const;

export function DocSemanticsPanel({
  id,
  semantics,
  tags,
  inbox,
}: {
  id: string;
  semantics: DocSemantics;
  tags: string[];
  inbox: boolean;
}) {
  const router = useRouter();
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState(semantics.summary);
  const [regenerating, setRegenerating] = useState(false);
  const savedHashRef = useRef(semantics.hash);

  async function patch(body: Record<string, unknown>): Promise<boolean> {
    const res = await fetch(`/api/documents/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return res.ok;
  }

  async function saveSummary() {
    const ok = await patch({ summary: summaryDraft });
    setEditingSummary(false);
    if (ok) router.refresh();
  }

  async function changeKind(kind: string) {
    const ok = await patch({ docKind: kind });
    if (ok) router.refresh();
  }

  /** 单个 / 全部采纳：合并进人工 tags（小写 + 去重，与 TagEditor 同一规则）。 */
  async function acceptTags(accept: string[]) {
    const merged = [...new Set([...tags.map((t) => t.toLowerCase()), ...accept.map((t) => t.toLowerCase())])];
    const ok = await patch({ tags: merged });
    if (ok) router.refresh();
  }

  /** 手动重生成（触发点④）：清哈希 → 后台立即跑 → 轮询等哈希变化。 */
  async function regenerate() {
    if (regenerating) return;
    setRegenerating(true);
    savedHashRef.current = semantics.hash;
    try {
      const res = await fetch(`/api/documents/${id}/semantics`, { method: "POST" });
      if (!res.ok) return;
      // 生成是秒级（3~10s）：每 2s 查一次，最多 30s，超时静默放弃。
      for (let i = 0; i < 15; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        const check = await fetch(`/api/documents/${id}`);
        if (!check.ok) continue;
        const data = (await check.json()) as { document?: { semantics?: DocSemantics } };
        const next = data.document?.semantics;
        if (next && next.hash !== savedHashRef.current) {
          router.refresh();
          return;
        }
      }
    } finally {
      setRegenerating(false);
    }
  }

  const pendingTags = semantics.aiTags.filter(
    (tag) => !tags.map((t) => t.toLowerCase()).includes(tag.toLowerCase()),
  );

  return (
    <section
      className="mt-4 rounded-xl border border-foreground/[0.08] bg-card/60 p-4 print:hidden"
      aria-label="文档语义"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <Sparkles className="size-3 text-brand" />
          <span>AI 语义</span>
          <select
            value={semantics.docKind}
            onChange={(e) => void changeKind(e.target.value)}
            className="rounded-md border border-foreground/12 bg-background/60 px-1.5 py-0.5 text-[11px] text-foreground outline-none transition focus:border-primary/60"
            aria-label="文档类型"
          >
            {KIND_OPTIONS.map((kind) => (
              <option key={kind || "none"} value={kind}>
                {KIND_LABELS[kind] ?? kind}
              </option>
            ))}
          </select>
          {semantics.summaryManual || semantics.aiTagsManual || semantics.docKindManual ? (
            <span className="rounded border border-foreground/12 bg-muted/60 px-1.5 py-0.5 text-[10px]">
              含人工修改（不再自动覆盖）
            </span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => void regenerate()}
          disabled={regenerating || inbox}
          title={inbox ? "草稿不生成语义字段" : "按当前内容重新生成 AI 摘要与标签"}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition hover:text-foreground disabled:cursor-wait disabled:opacity-50"
        >
          {regenerating ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <RefreshCw className="size-3" />
          )}
          {regenerating ? "生成中…" : "重新生成"}
        </button>
      </div>

      {/* 摘要 */}
      <div className="mt-2">
        {editingSummary ? (
          <div className="space-y-1.5">
            <textarea
              autoFocus
              value={summaryDraft}
              rows={3}
              onChange={(e) => setSummaryDraft(e.target.value)}
              className="w-full rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-1.5 text-sm text-foreground outline-none transition focus:border-primary/60"
            />
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => void saveSummary()}
                className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-foreground shadow-panel transition hover:border-foreground/25"
              >
                <Check className="size-3" /> 保存摘要
              </button>
              <button
                type="button"
                onClick={() => {
                  setSummaryDraft(semantics.summary);
                  setEditingSummary(false);
                }}
                className="rounded-md px-2 py-1 text-[11px] text-muted-foreground transition hover:text-foreground"
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setSummaryDraft(semantics.summary);
              setEditingSummary(true);
            }}
            title="点开修改摘要（修改后 AI 不再自动覆盖）"
            className="block w-full rounded-lg px-1 py-0.5 text-left text-sm leading-relaxed text-foreground/90 transition hover:bg-muted/50"
          >
            {semantics.summary || (
              <span className="text-muted-foreground">
                {inbox ? "草稿不生成摘要" : "暂无摘要——保存后 AI 会自动生成"}
              </span>
            )}
          </button>
        )}
      </div>

      {/* AI 建议标签 */}
      {semantics.aiTags.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">建议标签：</span>
          {semantics.aiTags.map((tag) => {
            const accepted = !pendingTags.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                onClick={() => void acceptTags([tag])}
                disabled={accepted}
                title={accepted ? "已在人工标签里" : "点一下采纳为正式标签"}
                className={`rounded-full border px-2 py-0.5 text-[11px] transition ${
                  accepted
                    ? "border-foreground/12 bg-muted/60 text-muted-foreground"
                    : "border-brand/40 bg-brand/10 text-foreground hover:border-brand/70"
                } disabled:cursor-default`}
              >
                {tag}
              </button>
            );
          })}
          {pendingTags.length > 1 ? (
            <button
              type="button"
              onClick={() => void acceptTags(pendingTags)}
              className="rounded-full border border-foreground/12 bg-card px-2 py-0.5 text-[11px] text-foreground shadow-panel transition hover:border-foreground/25"
            >
              全部采纳
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
