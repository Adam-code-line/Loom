"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Check, Loader2, RefreshCw, Sparkles, X } from "lucide-react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { DocSemantics } from "@/lib/documents/types";

/**
 * 文档语义面板（docs/上下文系统设计.md §3.2，P0）。
 *
 * 展示 AI 生成的 summary / aiTags / docKind，三者都可人工改（改了就停止自动覆盖），
 * 还有"重新生成"按钮（清 semanticsHash → 后台立即重跑）。
 *
 * 生成状态来自落库的 semantics.status（queued / running / ok / failed）：
 * 正式化、编辑、重生成都会经服务端排程，面板对"生成中"自动轮询——
 * 状态到 ok / failed 就 router.refresh() 换新数据。
 *
 * 失败提示是**暂时的**，不是钉在面板上的永久标签：徽章显示 10s 后自动收起，
 * 也可点 × 手动关掉；"重试"按钮与它的 title 提示保留——失败这个事实
 * 要让用户知道（静默地空不行），但不需要每次打开文档都再被提醒一遍。
 */

const KIND_LABELS: Record<string, string> = {
  "": "未分类",
  note: "随手记",
  plan: "计划",
  analysis: "分析",
  reference: "资料",
  session: "会话整理",
  index: "索引页",
  synthesis: "主题页",
};

const KIND_OPTIONS = ["", "note", "plan", "analysis", "reference", "session", "index", "synthesis"] as const;

export function DocSemanticsPanel({
  id,
  semantics,
  tags,
  inbox,
  canEdit = true,
}: {
  id: string;
  semantics: DocSemantics;
  tags: string[];
  inbox: boolean;
  /**
   * 可编辑（团队协作 P0 收敛）：改类型/摘要/采纳标签/重生成全是 PATCH 写动作
   * （edit 档才放行）。view/comment 接收者面板退化为纯展示。
   */
  canEdit?: boolean;
}) {
  const router = useRouter();
  const [editingSummary, setEditingSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState(semantics.summary);
  const [regenerating, setRegenerating] = useState(false);

  /**
   * 失败提示的可见窗口：进 failed 状态时显示，10s 后自动收起（或点 × 手动关）。
   * 每次进入 failed（现场轮询观察到 / 刷新页面读到落库值）都重新计一次窗口——
   * 提醒一次就够，不做成永久标签。状态离开 failed（重试/成功）时复位。
   */
  const [failureVisible, setFailureVisible] = useState(true);
  useEffect(() => {
    if (semantics.status !== "failed") {
      setFailureVisible(true);
      return;
    }
    const timer = setTimeout(() => setFailureVisible(false), 10_000);
    return () => clearTimeout(timer);
  }, [semantics.status]);
  const showFailure = semantics.status === "failed" && failureVisible;

  /**
   * 生成中自动轮询：状态进 queued / running（正式化、编辑、重生成都会走到）
   * 就每 2s 查一次，看到终态（ok / failed）刷新换新数据；45s 超时兜底刷新一次
   * ——服务端重启导致状态卡住时，至少给用户一次看到真实状态的机会。
   */
  const status = semantics.status;
  const generating = status === "queued" || status === "running";
  useEffect(() => {
    if (inbox || !generating) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/documents/${id}`);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { document?: { semantics?: DocSemantics } };
        const next = data.document?.semantics;
        if (next && next.status !== "queued" && next.status !== "running") {
          router.refresh();
        }
      } catch {
        // 网络抖动：下一轮再试，轮询有上限不会无限打。
      }
    }, 2_000);
    const giveUp = setTimeout(() => {
      if (!cancelled) router.refresh();
    }, 45_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      clearTimeout(giveUp);
    };
  }, [generating, id, inbox, router, status]);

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

  /** 手动重生成（触发点④）：清哈希 → 后台立即跑。UI 交给上面的状态轮询。 */
  async function regenerate() {
    if (regenerating) return;
    setRegenerating(true);
    try {
      await fetch(`/api/documents/${id}/semantics`, { method: "POST" });
      // 刷新拿到 queued 状态，轮询 effect 接管之后的"生成中 → 终态"。
      router.refresh();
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
          {canEdit ? (
            // "" = 未分类，Radix Select 不允许空串 value，映射成 __none。
            <Select
              value={semantics.docKind || "__none"}
              onValueChange={(next) => void changeKind(next === "__none" ? "" : next)}
            >
              <SelectTrigger
                aria-label="文档类型"
                className="h-auto w-auto gap-0.5 border-foreground/12 px-1.5 py-0.5 text-[11px]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KIND_OPTIONS.map((kind) => (
                  <SelectItem key={kind || "__none"} value={kind || "__none"}>
                    {KIND_LABELS[kind] ?? kind}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span>{KIND_LABELS[semantics.docKind] ?? (semantics.docKind || "未分类")}</span>
          )}
          {semantics.summaryManual || semantics.aiTagsManual || semantics.docKindManual ? (
            <span className="rounded border border-foreground/12 bg-muted/60 px-1.5 py-0.5 text-[10px]">
              含人工修改（不再自动覆盖）
            </span>
          ) : null}
          {/* 生成状态徽章：生成中转圈；失败只提醒一个窗口期，不是永久标签。 */}
          {generating ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-brand/40 bg-brand/10 px-2 py-0.5 text-[10px] text-foreground">
              <Loader2 className="size-3 animate-spin" aria-hidden />
              {status === "queued" ? "已排队，即将生成…" : "正在生成…"}
            </span>
          ) : null}
          {showFailure ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[10px] text-destructive">
              <AlertCircle className="size-3" aria-hidden />
              生成失败
              <button
                type="button"
                onClick={() => setFailureVisible(false)}
                aria-label="关闭失败提示"
                title="收起这条提示（右上角仍可重试）"
                className="rounded-full transition hover:bg-destructive/20"
              >
                <X className="size-3" aria-hidden />
              </button>
            </span>
          ) : null}
        </div>
        {canEdit ? (
          <button
            type="button"
            onClick={() => void regenerate()}
            disabled={regenerating || generating || inbox}
            title={
              inbox
                ? "草稿不生成语义字段"
                : generating
                  ? "正在生成中"
                  : status === "failed"
                    ? "上次生成失败，点这里重试"
                    : "按当前内容重新生成 AI 摘要与标签"
            }
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition hover:text-foreground disabled:cursor-wait disabled:opacity-50"
          >
            {regenerating || generating ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            {regenerating ? "生成中…" : status === "failed" ? "重试" : "重新生成"}
          </button>
        ) : null}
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
        ) : canEdit ? (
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
              <span className={showFailure ? "text-destructive" : "text-muted-foreground"}>
                {inbox
                  ? "草稿不生成摘要"
                  : showFailure
                    ? "AI 生成失败（可能未配置语义模型或输出异常）——点右上角「重试」再试一次"
                    : generating
                      ? "AI 正在生成摘要与标签…"
                      : status === "failed"
                        ? "暂无摘要——上次生成失败过，可点右上角「重试」"
                        : "暂无摘要——保存后 AI 会自动生成"}
              </span>
            )}
          </button>
        ) : (
          <div className="rounded-lg px-1 py-0.5 text-sm leading-relaxed text-foreground/90">
            {semantics.summary || (
              <span className={showFailure ? "text-destructive" : "text-muted-foreground"}>
                {inbox ? "草稿不生成摘要" : status === "failed" ? "暂无摘要" : "暂无摘要"}
              </span>
            )}
          </div>
        )}
      </div>

      {/* AI 建议标签 */}
      {semantics.aiTags.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">建议标签：</span>
          {semantics.aiTags.map((tag) => {
            const accepted = !pendingTags.includes(tag);
            // 只读视角：徽章退化为静态展示（采纳是 PATCH 写动作）。
            if (!canEdit) {
              return (
                <span
                  key={tag}
                  className="rounded-full border border-foreground/12 bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground"
                >
                  {tag}
                </span>
              );
            }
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
          {canEdit && pendingTags.length > 1 ? (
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
