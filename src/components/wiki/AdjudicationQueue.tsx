"use client";

import { useEffect, useState } from "react";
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
  ADJUDICATION_DECISIONS,
  ADJUDICATION_KIND_LABELS,
  ADJUDICATION_NOTE_MAX,
  ADJUDICATION_RECENT_DAYS,
  ADJUDICATION_SHOWN_PER_DOC,
  decisionHint,
  decisionLabel,
  decisionNeedsNote,
  type AdjudicationDecision,
  type LoadedAdjudicationDoc,
} from "@/lib/wiki/adjudication";
import { cn } from "@/lib/utils";

/**
 * 待裁决（F2；2026-12-17 简化）：只收显式「## 待确认」与行内 ⚠ 标记，一篇文档一张卡片。
 *
 * 两种提交都先记录裁决（决定 + 人 + 时间），让这篇的未决条目不再出现：
 *   - 「记录裁决」只写判断，不碰文档；
 *   - 「让 AI 按我的裁决起草提案」额外派发 custom 任务，由 Agent 走
 *     propose_edit 产出待签收提案——签收前正文不变（Agent 红线）。
 * 最近 30 天没有更新的文档收进「更早」折叠区，默认不打扰。
 */

type Notice = { tone: "ok" | "error"; text: string };

export function AdjudicationQueue({
  items,
  initialDocId,
}: {
  items: LoadedAdjudicationDoc[];
  initialDocId?: string;
}) {
  const current = items.filter((item) => !item.older);
  const older = items.filter((item) => item.older);
  const initialIsOlder = Boolean(
    initialDocId && older.some((item) => item.docId === initialDocId),
  );
  const [showOlder, setShowOlder] = useState(initialIsOlder);

  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center">
        <Scale className="mx-auto size-5 text-muted-foreground" aria-hidden />
        <p className="mt-2 text-sm font-medium text-foreground">当前没有待确认的条目</p>
        <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
          文档里的「## 待确认」小节与行内 ⚠ 标记会汇总到这里；处理过的不会再出现。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {current.length > 0 ? (
        <QueueBody
          items={current}
          initialDocId={initialIsOlder ? undefined : initialDocId}
        />
      ) : (
        <p className="text-2xs text-muted-foreground">
          最近 {ADJUDICATION_RECENT_DAYS} 天更新的文档里没有待确认的条目。
        </p>
      )}

      {older.length > 0 ? (
        <div className="rounded-xl border border-dashed border-foreground/12 px-3 py-2">
          <button
            type="button"
            aria-expanded={showOlder}
            onClick={() => setShowOlder((value) => !value)}
            className="text-2xs text-muted-foreground transition hover:text-foreground"
          >
            {showOlder
              ? "收起更早的待确认"
              : `展开更早的待确认（${ADJUDICATION_RECENT_DAYS} 天前更新）`}
          </button>
          {showOlder ? (
            <div className="mt-3">
              <QueueBody
                items={older}
                initialDocId={initialIsOlder ? initialDocId : undefined}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function QueueBody({
  items,
  initialDocId,
}: {
  items: LoadedAdjudicationDoc[];
  initialDocId?: string;
}) {
  const router = useRouter();
  const [index, setIndex] = useState(() => {
    if (!initialDocId) return 0;
    const found = items.findIndex((item) => item.docId === initialDocId);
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
  }, [current?.docId]);

  const needsNote = current && decision ? decisionNeedsNote(decision) : false;
  const canSubmit =
    Boolean(current) &&
    Boolean(decision) &&
    busy === null &&
    (!needsNote || note.trim().length > 0);

  const noteLabel = decision === "neither" ? "正确说法（必填）" : "补充说明（可选）";
  const notePlaceholder =
    decision === "neither"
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
          docId: current.docId,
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
          ? "已记录裁决，并派发 AI 起草任务。完成后到工作台签收修改提案；签收前正文不会变化。"
          : "已记录裁决，这篇文档的待确认不会再出现在待裁决清单里。",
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

  if (!current) {
    return (
      <div className="space-y-3">
        {notice ? <NoticeBar notice={notice} /> : null}
        <div className="rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center">
          <p className="text-sm font-medium text-foreground">这一轮看完了</p>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            未处理的还留在清单里，想处理时再回来，不用一次清空。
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
  const shownEntries = current.entries.slice(0, ADJUDICATION_SHOWN_PER_DOC);
  const hiddenCount = current.entries.length - shownEntries.length;

  return (
    <div className="space-y-3">
      {notice ? <NoticeBar notice={notice} /> : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-2xs text-muted-foreground">
          第 <span className="tabular-nums text-foreground">{index + 1}</span> /{" "}
          <span className="tabular-nums">{total}</span> 篇 · 一次只看一篇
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            href={`/docs/${current.docId}`}
            title="打开文档"
            className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground transition hover:text-brand"
          >
            <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{current.docTitle}</span>
          </Link>
          <span className="text-3xs text-muted-foreground">
            {current.editable ? "本篇待确认" : "只读文档"}
          </span>
        </div>

        <div className="mt-3 space-y-2">
          {shownEntries.map((entry) => (
            <div
              key={entry.key}
              className="rounded-lg border border-foreground/10 bg-background/40 p-3"
            >
              <span className="inline-flex items-center gap-1 text-3xs font-medium tracking-wide text-muted-foreground">
                <Scale className="size-3" aria-hidden />
                {ADJUDICATION_KIND_LABELS[entry.kind]}
              </span>
              <p className="mt-1.5 text-xs leading-relaxed text-foreground">{entry.excerpt}</p>
              {entry.kind === "marker" && entry.detail ? (
                <p className="mt-2 border-t border-foreground/[0.06] pt-2 text-2xs leading-relaxed text-muted-foreground">
                  {entry.detail}
                </p>
              ) : null}
            </div>
          ))}
        </div>
        {hiddenCount > 0 ? (
          <p className="mt-2 text-3xs text-muted-foreground">
            另有 {hiddenCount} 条同篇待确认未展开，记录时一并处理。
          </p>
        ) : null}

        {current.topics.length > 0 ? (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
            <span className="shrink-0">所属主题页</span>
            {current.topics.slice(0, 5).map((topic) => (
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
          <p className="text-xs font-medium text-foreground">这篇怎么处理？</p>
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {ADJUDICATION_DECISIONS.map((value) => {
              const active = decision === value;
              return (
                <button
                  key={value}
                  type="button"
                  disabled={busy !== null}
                  aria-pressed={active}
                  onClick={() => setDecision(value)}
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
                    {decisionLabel(value)}
                  </span>
                  <span className="mt-0.5 block text-3xs leading-snug text-muted-foreground">
                    {decisionHint(value)}
                  </span>
                </button>
              );
            })}
          </div>

          {decision ? (
            <div className="mt-3">
              <label
                htmlFor={`adjudication-note-${current.docId}`}
                className="text-2xs text-muted-foreground"
              >
                {noteLabel}
              </label>
              <textarea
                id={`adjudication-note-${current.docId}`}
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
            {current.editable && decision !== "resolved" ? (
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
            「记录裁决」只记住你的判断（决定 + 你 + 时间），让这篇的待确认不再出现，不会改文档。
            {current.editable
              ? " 「让 AI 按我的裁决起草提案」会同时派发一个 Agent 任务，产出待签收的修改提案；你签收前正文不会变化。"
              : " 你在这篇文档上没有编辑权限，只能记录裁决；要改内容请让文档所有者处理。"}
            {decision === "resolved"
              ? " 「保留现状」只记录核实结果，不需要 AI 起草。"
              : ""}
          </p>
          {current.editable ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-3xs text-muted-foreground">
              <span>也可以直接去改文档：</span>
              <Link
                href={`/docs/${current.docId}`}
                className="inline-flex items-center gap-1 rounded-md border border-foreground/10 px-1.5 py-0.5 text-3xs text-foreground transition hover:border-brand/35"
              >
                打开《{current.docTitle}》
              </Link>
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
