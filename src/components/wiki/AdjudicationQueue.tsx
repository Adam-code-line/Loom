"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  FileText,
  Loader2,
  Scale,
  SkipForward,
  Sparkles,
} from "lucide-react";

import {
  ADJUDICATION_KIND_LABELS,
  ADJUDICATION_NOTE_MAX,
  decisionHint,
  decisionLabel,
  decisionNeedsNote,
  decisionsForKind,
  type AdjudicationDecision,
  type AdjudicationKind,
  type LoadedAdjudicationItem,
} from "@/lib/wiki/adjudication";
import { cn } from "@/lib/utils";

/**
 * 待裁决队列（F2）：一次只看一条，先跳过也不施压。
 *
 * 两种提交都先记录裁决（决定 + 人 + 时间），让这条不再出现：
 *   - 「记录裁决」只写判断，不碰文档；
 *   - 「让 AI 按我的裁决起草提案」额外派发 custom 任务，由 Agent 走
 *     propose_edit 产出待签收提案——签收前正文不变（Agent 红线）。
 */

type Notice = { tone: "ok" | "error"; text: string };

export function AdjudicationQueue({
  items,
  initialKey,
}: {
  items: LoadedAdjudicationItem[];
  initialKey?: string;
}) {
  const router = useRouter();
  const [index, setIndex] = useState(() => {
    if (!initialKey) return 0;
    const found = items.findIndex((item) => item.key === initialKey);
    return found >= 0 ? found : 0;
  });
  const [decision, setDecision] = useState<AdjudicationDecision | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"record" | "draft" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const current = index < items.length ? items[index] : null;

  useEffect(() => {
    setDecision(null);
    setNote("");
  }, [current?.key]);

  const options = useMemo(() => {
    if (!current) return [];
    return decisionsForKind(current.kind).map((value) => ({
      value,
      label: decisionLabel(current.kind, value),
      hint: decisionHint(current.kind, value),
    }));
  }, [current]);

  const needsNote = current && decision ? decisionNeedsNote(current.kind, decision) : false;
  const canSubmit =
    Boolean(current) &&
    Boolean(decision) &&
    busy === null &&
    (!needsNote || note.trim().length > 0);

  const noteLabel =
    decision === "keep_both"
      ? "适用条件（必填）"
      : decision === "neither"
        ? "正确说法（必填）"
        : "补充说明（可选）";
  const notePlaceholder =
    decision === "keep_both"
      ? "例如：A 适用于默认配置，B 适用于开启压缩后的场景。"
      : decision === "neither"
        ? "用一句话写下你确认的正确说法，AI 会据此起草修改提案。"
        : "有需要补充的背景可以写在这里（可选）。";

  async function submit(draft: boolean): Promise<void> {
    if (!current || !decision || !canSubmit) return;
    setBusy(draft ? "draft" : "record");
    setNotice(null);
    try {
      const res = await fetch("/api/wiki/adjudications", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          key: current.key,
          decision,
          note,
          draft,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { error?: string; taskId?: string; deduped?: boolean }
        | null;
      if (!res.ok) {
        throw new Error(data?.error ?? "提交失败");
      }
      setDecision(null);
      setNote("");
      setNotice({
        tone: "ok",
        text: draft
          ? "已记录裁决，并派发 AI 起草任务。完成后到任务台签收修改提案；签收前正文不会变化。"
          : "已记录裁决，这条不会再出现在待裁决清单里。",
      });
      router.refresh();
    } catch (error) {
      setNotice({
        tone: "error",
        text: error instanceof Error ? error.message : "提交失败",
      });
    } finally {
      setBusy(null);
    }
  }

  if (items.length === 0) {
    return (
      <div className="space-y-3">
        {notice ? <NoticeBar notice={notice} /> : null}
        <div className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center">
          <Scale className="mx-auto size-5 text-muted-foreground" aria-hidden />
          <p className="mt-2 text-sm font-medium text-foreground">当前没有待裁决的分歧</p>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            主题页的「待确认」与体检发现的疑似矛盾会汇总到这里；处理过的不会再出现。
          </p>
        </div>
      </div>
    );
  }

  if (!current) {
    return (
      <div className="space-y-3">
        {notice ? <NoticeBar notice={notice} /> : null}
        <div className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center">
          <p className="text-sm font-medium text-foreground">这一轮看完了</p>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            还有 {items.length} 条留在清单里，想处理时再回来，不用一次清空。
          </p>
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                setIndex(items.length - 1);
                setNotice(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 px-3 py-1.5 text-2xs text-foreground transition hover:border-brand/35"
            >
              <ArrowLeft className="size-3" aria-hidden />
              回到上一条
            </button>
            <button
              type="button"
              onClick={() => {
                setIndex(0);
                setNotice(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 px-3 py-1.5 text-2xs text-foreground transition hover:border-brand/35"
            >
              从头再看
              <ArrowRight className="size-3" aria-hidden />
            </button>
          </div>
        </div>
      </div>
    );
  }

  const total = items.length;
  const kindLabel = ADJUDICATION_KIND_LABELS[current.kind];
  const isConflict = current.kind === "conflict";

  return (
    <div className="space-y-3">
      {notice ? <NoticeBar notice={notice} /> : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-2xs text-muted-foreground">
          第 <span className="tabular-nums text-foreground">{index + 1}</span> /{" "}
          <span className="tabular-nums">{total}</span> 条 · 一次只看一条
        </p>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={busy !== null || index === 0}
              onClick={() => {
                setNotice(null);
                setIndex((value) => Math.max(0, value - 1));
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-2xs text-muted-foreground transition hover:bg-secondary/50 hover:text-foreground disabled:opacity-50"
            >
              <ArrowLeft className="size-3" aria-hidden />
              上一条
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setNotice(null);
                setIndex((value) => value + 1);
              }}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-2xs text-muted-foreground transition hover:bg-secondary/50 hover:text-foreground disabled:opacity-50"
            >
              <SkipForward className="size-3" aria-hidden />
              先跳过
            </button>
          </div>
        </div>

      <article className="rounded-xl border border-foreground/10 bg-card/60 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-background/50 px-2 py-0.5 text-3xs font-medium text-muted-foreground">
            <Scale className="size-3" aria-hidden />
            {kindLabel}
          </span>
          {isConflict ? (
            <span className="text-2xs text-muted-foreground">{current.detail}</span>
          ) : null}
        </div>

        {isConflict ? (
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            {current.claims.slice(0, 2).map((claim, claimIndex) => (
              <div
                key={`${claim.docId}:${claimIndex}`}
                className="min-w-0 rounded-lg border border-foreground/10 bg-background/40 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-3xs font-medium tracking-wide text-muted-foreground">
                    说法 {claimIndex === 0 ? "A" : "B"}
                  </span>
                  <Link
                    href={`/docs/${claim.docId}`}
                    className="inline-flex min-w-0 items-center gap-1 text-3xs text-muted-foreground transition hover:text-foreground"
                  >
                    <FileText className="size-3 shrink-0" aria-hidden />
                    <span className="truncate">{claim.docTitle}</span>
                  </Link>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-foreground">{claim.excerpt}</p>
              </div>
            ))}
          </div>
        ) : (
          current.claims.slice(0, 1).map((claim) => (
            <div
              key={claim.docId}
              className="mt-3 rounded-lg border border-foreground/10 bg-background/40 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-3xs font-medium tracking-wide text-muted-foreground">
                  待确认原文
                </span>
                <Link
                  href={`/docs/${claim.docId}`}
                  className="inline-flex min-w-0 items-center gap-1 text-3xs text-muted-foreground transition hover:text-foreground"
                >
                  <FileText className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{claim.docTitle}</span>
                </Link>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-foreground">{claim.excerpt}</p>
              {current.detail && current.detail !== "来自「## 待确认」小节" ? (
                <p className="mt-2 border-t border-foreground/[0.06] pt-2 text-2xs leading-relaxed text-muted-foreground">
                  {current.detail}
                </p>
              ) : null}
            </div>
          ))
        )}

        {current.topics.length > 0 ? (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
            <span className="shrink-0">所属主题页</span>
            {current.topics.map((topic) => (
              <Link
                key={topic.id}
                href={`/docs/${topic.id}`}
                className="max-w-full truncate rounded-md border border-foreground/10 bg-background/40 px-2 py-0.5 text-2xs text-foreground transition hover:border-brand/35"
              >
                {topic.title}
              </Link>
            ))}
          </div>
        ) : null}

        <div className="mt-4 border-t border-foreground/[0.06] pt-3">
          <p className="text-xs font-medium text-foreground">这条你怎么判断？</p>
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {options.map((option) => {
              const active = decision === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  disabled={busy !== null}
                  aria-pressed={active}
                  onClick={() => setDecision(option.value)}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-left transition disabled:opacity-50",
                    active
                      ? "border-brand/45 bg-brand/[0.06]"
                      : "border-foreground/10 bg-background/40 hover:border-foreground/20",
                  )}
                >
                  <span
                    className={cn(
                      "block text-2xs font-medium",
                      active ? "text-brand" : "text-foreground",
                    )}
                  >
                    {option.label}
                  </span>
                  <span className="mt-0.5 block text-3xs leading-snug text-muted-foreground">
                    {option.hint}
                  </span>
                </button>
              );
            })}
          </div>

          {decision ? (
            <div className="mt-3">
              <label
                htmlFor={`adjudication-note-${current.key}`}
                className="text-2xs text-muted-foreground"
              >
                {noteLabel}
              </label>
              <textarea
                id={`adjudication-note-${current.key}`}
                value={note}
                maxLength={ADJUDICATION_NOTE_MAX}
                rows={3}
                disabled={busy !== null}
                onChange={(event) => setNote(event.target.value)}
                placeholder={notePlaceholder}
                className="mt-1 w-full resize-y rounded-lg border border-foreground/12 bg-background/60 px-3 py-2 text-xs leading-relaxed text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60 disabled:opacity-50"
              />
              <p className="mt-1 text-right text-3xs tabular-nums text-muted-foreground">
                {note.length} / {ADJUDICATION_NOTE_MAX}
              </p>
            </div>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => void submit(false)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 px-3 py-1.5 text-2xs text-foreground transition hover:border-brand/35 disabled:opacity-50"
            >
              {busy === "record" ? (
                <Loader2 className="size-3 animate-spin" aria-hidden />
              ) : (
                <Check className="size-3" aria-hidden />
              )}
              记录裁决
            </button>
            {current.draftable && decision !== "resolved" ? (
              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => void submit(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-brand/40 bg-brand/[0.08] px-3 py-1.5 text-2xs font-medium text-brand transition hover:bg-brand/[0.12] disabled:opacity-50"
                title="记录裁决并派发 custom 任务，Agent 只会产出待签收提案"
              >
                {busy === "draft" ? (
                  <Loader2 className="size-3 animate-spin" aria-hidden />
                ) : (
                  <Sparkles className="size-3" aria-hidden />
                )}
                让 AI 按我的裁决起草提案
              </button>
            ) : null}
            {!decision ? (
              <span className="text-3xs text-muted-foreground">先选一个判断</span>
            ) : !canSubmit && busy === null ? (
              <span className="text-3xs text-muted-foreground">
                {needsNote ? "请先写下说明" : "正在提交…"}
              </span>
            ) : null}
          </div>

          <p className="mt-3 text-3xs leading-relaxed text-muted-foreground">
            「记录裁决」只记住你的判断（决定 + 你 + 时间），让这条不再出现，不会改文档。
            {current.draftable
              ? " 「让 AI 按我的裁决起草提案」会同时派发一个 Agent 任务，产出待签收的修改提案；你签收前正文不会变化。"
              : " 你在相关文档上没有编辑权限，只能记录裁决；要改内容请让文档所有者处理。"}
            {decision === "resolved"
              ? " 「保留现状」只记录核实结果，不需要 AI 起草。"
              : ""}
          </p>
          {current.draftable ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-3xs text-muted-foreground">
              <span>也可以直接去改文档：</span>
              {current.claims.map((claim) =>
                current.editableDocIds.includes(claim.docId) ? (
                  <Link
                    key={claim.docId}
                    href={`/docs/${claim.docId}`}
                    className="inline-flex items-center gap-1 rounded-md border border-foreground/10 px-1.5 py-0.5 text-3xs text-foreground transition hover:border-brand/35"
                  >
                    打开《{claim.docTitle}》
                  </Link>
                ) : null,
              )}
            </div>
          ) : null}
        </div>
      </article>
    </div>
  );
}

function NoticeBar({ notice }: { notice: Notice }) {
  return (
    <p
      role="status"
      className={cn(
        "rounded-lg border px-3 py-2 text-2xs leading-relaxed",
        notice.tone === "ok"
          ? "border-brand/25 bg-brand/[0.04] text-foreground"
          : "border-destructive/30 bg-destructive/[0.06] text-destructive",
      )}
    >
      {notice.text}
    </p>
  );
}
