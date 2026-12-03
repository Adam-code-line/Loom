"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FilePenLine, FilePlus2, FolderInput, Link2, Loader2, Tags } from "lucide-react";

/**
 * 待签收提案的视图模型（RSC 页组装，客户端只渲染）。
 * 时间与任务语境都在服务端拼好——客户端组件不直接碰 Date/prisma。
 */
export type PendingProposalView = {
  id: string;
  kind: string;
  rationale: string;
  timeLabel: string;
  taskLabel: string;
  taskGoal: string;
  lowRisk: boolean;
  docTitle: string | null;
  broken?: boolean;
  newDoc?: { title: string; docKind?: string; tags: string[]; preview: string };
  tags?: { add: string[]; remove: string[] };
  move?: { folderId: string | null; folderPath: string };
  /** edit_doc：标题变更 + 行级 diff 片段（服务端算好并截断，客户端只渲染）。 */
  edit?: {
    title?: string;
    added: number;
    removed: number;
    truncated: boolean;
    lines: Array<{ kind: "same" | "add" | "del"; text: string }>;
  };
  /** link_suggestions：要补的 [[双链]]。 */
  links?: Array<{ targetTitle: string; reason: string }>;
};

/**
 * 待签收提案列表（任务台右栏主体，docs/Agent编排方案.md §7）。
 *
 * 三种签收面共用一套动作（接受 / 拒绝），差异只在预览形态：
 *   - new_doc：逐条预览（标题 / 标签 / 正文摘选），**不参与批量**（拍板②：
 *     审阅即转正，必须看见内容才点接受）；
 *   - tag_suggestions / move：低风险，可单条也可批量（方案 §7.2）。
 *
 * 接受结果 stale（目标被删 / 撤权 / 目录没了）不是错误：就地提示"已失效"，
 * router.refresh() 之后它自然从待签收列表消失。
 */

const KIND_META: Record<string, { label: string; icon: typeof Tags }> = {
  new_doc: { label: "新建文档", icon: FilePlus2 },
  edit_doc: { label: "编辑建议", icon: FilePenLine },
  tag_suggestions: { label: "标签建议", icon: Tags },
  link_suggestions: { label: "相关主题", icon: Link2 },
  move: { label: "移动目录", icon: FolderInput },
};

export function ProposalReview({ proposals }: { proposals: PendingProposalView[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const lowRisk = proposals.filter((p) => p.lowRisk);
  const previews = proposals.filter((p) => !p.lowRisk);

  async function act(id: string, action: "accept" | "reject") {
    setBusy(id);
    setNotice(null);
    try {
      const res = await fetch(`/api/agent/proposals/${id}/${action}`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; status?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      if (action === "accept" && data.status === "stale") {
        setNotice("该提案已标记为失效：目标被删 / 撤权 / 目录没了，或文档已有新版本。基于最新内容重跑任务即可。");
      }
      router.refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "操作失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  }

  async function batchAccept(ids: string[]) {
    setBusy("batch");
    setNotice(null);
    try {
      const res = await fetch("/api/agent/proposals/batch-accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        results?: Array<{ status: string }>;
      };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      const results = data.results ?? [];
      const ok = results.filter((r) => r.status === "accepted").length;
      const stale = results.filter((r) => r.status === "stale").length;
      const failed = results.length - ok - stale;
      setNotice(
        `批量签收完成：接受 ${ok} 条${stale ? `，失效 ${stale} 条` : ""}${
          failed ? `，失败 ${failed} 条` : ""
        }。`,
      );
      router.refresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "批量签收失败");
    } finally {
      setBusy(null);
    }
  }

  if (proposals.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-foreground/15 p-8 text-center text-sm text-muted-foreground">
        没有待签收的提案。下发一条「整理收件箱」任务，AI 的整理结果会出现在这里。
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {notice ? (
        <p className="rounded-lg border border-foreground/12 bg-muted/40 px-3 py-2 text-xs text-foreground">
          {notice}
        </p>
      ) : null}

      {previews.length > 0 ? (
        <ul className="space-y-3">
          {previews.map((proposal) => (
            <ProposalCard
              key={proposal.id}
              proposal={proposal}
              busy={busy === proposal.id}
              onAct={(action) => void act(proposal.id, action)}
            />
          ))}
        </ul>
      ) : null}

      {lowRisk.length > 0 ? (
        <section>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              低风险建议 · {lowRisk.length} 条
            </h3>
            {lowRisk.length > 1 ? (
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void batchAccept(lowRisk.map((p) => p.id))}
                className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 bg-card px-2.5 py-1 text-[11px] text-foreground transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-60"
              >
                {busy === "batch" ? <Loader2 className="size-3 animate-spin" /> : null}
                全部接受
              </button>
            ) : null}
          </div>
          {/* 同一篇文档的多条建议聚在一组里（跨文档的批量看不出语境） */}
          <ul className="mt-2 space-y-2">
            {lowRisk.map((proposal) => (
              <ProposalCard
                key={proposal.id}
                proposal={proposal}
                busy={busy === proposal.id}
                onAct={(action) => void act(proposal.id, action)}
                compact
              />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function ProposalCard({
  proposal,
  busy,
  onAct,
  compact = false,
}: {
  proposal: PendingProposalView;
  busy: boolean;
  onAct: (action: "accept" | "reject") => void;
  compact?: boolean;
}) {
  const meta = KIND_META[proposal.kind] ?? { label: proposal.kind, icon: Tags };
  const Icon = meta.icon;

  return (
    <li
      className={
        compact
          ? "flex items-start gap-3 rounded-xl border border-foreground/10 bg-card/60 px-3 py-2.5"
          : "flex items-start gap-3 rounded-xl border border-foreground/10 bg-card px-4 py-3 shadow-panel"
      }
    >
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-[11px] uppercase tracking-wider text-muted-foreground">
            {meta.label}
          </span>
          <span className="text-[10px] text-muted-foreground/70">{proposal.timeLabel}</span>
          <span className="text-[10px] text-muted-foreground/70">{proposal.taskLabel}</span>
        </div>

        {proposal.broken ? (
          <p className="mt-1 text-xs text-destructive">提案内容损坏，无法应用——请拒绝它。</p>
        ) : proposal.newDoc ? (
          <div className="mt-1">
            <p className="text-sm font-medium text-foreground">{proposal.newDoc.title}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {proposal.newDoc.docKind ? `${proposal.newDoc.docKind} · ` : ""}
              {proposal.newDoc.tags.length > 0 ? `#${proposal.newDoc.tags.join(" #")} · ` : ""}
              正式文档
            </p>
            <p className="mt-1 line-clamp-3 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
              {proposal.newDoc.preview}
            </p>
          </div>
        ) : proposal.edit ? (
          <div className="mt-1">
            <p className="truncate text-[11px] text-muted-foreground">
              {proposal.docTitle ?? "（目标文档已不可见）"}
              {proposal.edit.title ? ` → 《${proposal.edit.title}》` : ""}
            </p>
            <p className="mt-0.5 text-[10px] tabular-nums text-muted-foreground/70">
              <span className="text-emerald-600">+{proposal.edit.added}</span>
              <span className="mx-1 text-muted-foreground/50">/</span>
              <span className="text-destructive">-{proposal.edit.removed}</span>
              {proposal.edit.truncated ? "（仅展示变更附近片段）" : ""}
            </p>
            {proposal.edit.lines.length > 0 ? (
              <div className="mt-1 max-h-56 overflow-auto rounded-lg border border-foreground/10 bg-muted/30 px-2 py-1.5 font-mono text-[10px] leading-relaxed">
                {proposal.edit.lines.map((line, index) => (
                  <div
                    key={index}
                    className={
                      line.kind === "add"
                        ? "whitespace-pre-wrap break-all text-emerald-600"
                        : line.kind === "del"
                          ? "whitespace-pre-wrap break-all text-destructive"
                          : "whitespace-pre-wrap break-all text-muted-foreground"
                    }
                  >
                    {(line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  ") + line.text}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : proposal.links ? (
          <div className="mt-1">
            <p className="truncate text-[11px] text-muted-foreground">
              {proposal.docTitle ?? "（目标文档已不可见）"}
            </p>
            <ul className="mt-0.5 space-y-0.5">
              {proposal.links.map((link) => (
                <li key={link.targetTitle} className="text-xs text-foreground">
                  <span className="text-brand">[[{link.targetTitle}]]</span>
                  {link.reason ? (
                    <span className="text-[10px] text-muted-foreground"> — {link.reason}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : proposal.tags ? (
          <div className="mt-1 text-xs text-foreground">
            <p className="truncate text-[11px] text-muted-foreground">
              {proposal.docTitle ?? "（目标文档已不可见）"}
            </p>
            <p className="mt-0.5 flex flex-wrap gap-1">
              {proposal.tags.add.map((tag) => (
                <span key={`a-${tag}`} className="rounded border border-brand/40 bg-brand/10 px-1.5 py-0.5 text-[10px] text-brand">
                  +{tag}
                </span>
              ))}
              {proposal.tags.remove.map((tag) => (
                <span key={`r-${tag}`} className="rounded border border-foreground/15 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground line-through">
                  {tag}
                </span>
              ))}
            </p>
          </div>
        ) : proposal.move ? (
          <p className="mt-1 text-xs text-foreground">
            <span className="text-muted-foreground">{proposal.docTitle ?? "（目标文档已不可见）"}</span>
            <span className="mx-1.5 text-muted-foreground">→</span>
            {proposal.move.folderPath || "根目录"}
          </p>
        ) : null}

        {proposal.rationale ? (
          <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground/80">
            理由：{proposal.rationale}（{proposal.taskGoal}）
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-col gap-1.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => onAct("accept")}
          className="inline-flex items-center gap-1 rounded-lg bg-foreground px-2.5 py-1 text-[11px] font-medium text-background transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
        >
          {busy ? <Loader2 className="size-3 animate-spin" /> : null}
          {proposal.newDoc ? "接受并转正" : "接受"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onAct("reject")}
          className="rounded-lg border border-foreground/12 px-2.5 py-1 text-[11px] text-muted-foreground transition hover:border-destructive/40 hover:text-destructive disabled:cursor-wait disabled:opacity-60"
        >
          拒绝
        </button>
      </div>
    </li>
  );
}
