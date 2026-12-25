"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  FilePenLine,
  FilePlus2,
  FolderInput,
  GitMerge,
  Layers,
  Link2,
  ListTree,
  Loader2,
  PencilLine,
  Tags,
  X,
} from "lucide-react";

import { REJECT_REASONS, REJECT_REASON_LABELS, type RejectReason } from "@/lib/agent/types";
import {
  acceptProposal,
  acceptProposalsBatch,
  mergeAcceptedTopic,
  rejectProposal,
  type TopicConflictInfo,
} from "@/lib/agent/proposal-client";
import { useOptionalChatWorkspace } from "@/components/chat/chat-workspace-context";

/**
 * 待签收提案的视图模型（RSC 页组装，客户端只渲染）。
 * 时间与任务语境都在服务端拼好——客户端组件不直接碰 Date/prisma。
 */
export type PendingProposalView = {
  id: string;
  kind: string;
  rationale: string;
  timeLabel: string;
  taskId: string;
  taskLabel: string;
  taskGoal: string;
  lowRisk: boolean;
  docTitle: string | null;
  broken?: boolean;
  /** new_doc：全文（审阅要看清，不再只给 200 字预览）。 */
  newDoc?: { title: string; docKind?: string; tags: string[]; content: string };
  /** merge：把多篇来源合并成一篇新文档。 */
  merge?: {
    title: string;
    content: string;
    tags: string[];
    sourceCount: number;
    sourceTitles: string[];
  };
  tags?: { add: string[]; remove: string[] };
  move?: { folderId: string | null; folderPath: string };
  /** edit_doc：标题变更 + 行级 diff（完整，超出上限才标记 truncated）+ 提案正文（可编辑）。 */
  edit?: {
    title?: string;
    added: number;
    removed: number;
    truncated: boolean;
    lines: Array<{ kind: "same" | "add" | "del"; text: string }>;
    proposedContent: string;
  };
  /** link_suggestions：要补的 [[双链]]。 */
  links?: Array<{ targetTitle: string; reason: string }>;
  /** wiki_structure：一次可整批签收的索引结构调整（移动 / 新建索引）。 */
  structure?: {
    summary: string;
    moves: Array<{ documentId: string; title: string; parentLabel: string }>;
    creates: Array<{ title: string; parentLabel: string }>;
  };
};

/**
 * 待签收提案列表（任务台主体，docs/05-对话与Agent/Agent编排方案.md §7 + 优化建议 §3.4）。
 *
 * B2 的变化：
 *   - **按任务分组**：同一任务产出的提案放在一起，能看出"这批整理想干什么"；
 *   - **全文 / 完整 diff**：new_doc 展开全文、edit 不再截 60 行（超出上限才提示）；
 *   - **编辑后接受**：new_doc / edit_doc 可以先改标题与正文再签收；
 *   - **结构化拒绝原因**：拒绝时选一个固定原因，便于聚合改进提示词。
 *
 * 接受结果 stale 不是错误：提示"已失效，可重跑"，刷新后从列表消失。
 */

const KIND_META: Record<string, { label: string; icon: typeof Tags }> = {
  new_doc: { label: "新建文档", icon: FilePlus2 },
  edit_doc: { label: "编辑建议", icon: FilePenLine },
  merge: { label: "合并文档", icon: Layers },
  tag_suggestions: { label: "标签建议", icon: Tags },
  link_suggestions: { label: "相关主题", icon: Link2 },
  move: { label: "移动文件夹", icon: FolderInput },
  wiki_structure: { label: "调整索引结构", icon: ListTree },
};

interface ProposalGroup {
  taskId: string;
  taskLabel: string;
  taskGoal: string;
  items: PendingProposalView[];
}

/**
 * 工作台 / 任务详情的待签收审阅区（默认进入：签收成功后 `router.refresh()` 让 RSC 重取）。
 * 实际渲染与交互都在 `ProposalReviewList`，对话任务卡共用同一份（P2）。
 */
export function ProposalReview({
  proposals,
  groupByTask = true,
}: {
  proposals: PendingProposalView[];
  groupByTask?: boolean;
}) {
  return <ProposalReviewList proposals={proposals} groupByTask={groupByTask} />;
}

/**
 * 可复用的待签收提案列表（工作台 / 任务详情 / 对话任务工作卡共用）。
 *
 * `onChanged` 不传时沿用 RSC 页面的 `router.refresh()`；对话任务卡没有 RSC 数据，
 * 传入自己的刷新回调（重取任务提案 / 状态接口）即可，签收流程与文案保持一套。
 */
export function ProposalReviewList({
  proposals,
  groupByTask = true,
  onChanged,
  emptyState,
}: {
  proposals: PendingProposalView[];
  groupByTask?: boolean;
  /** 签收 / 拒绝 / 批量签收后调用（参数是已处理的提案 id）；不传则 router.refresh()。 */
  onChanged?: (processedIds: string[]) => void | Promise<void>;
  /** 空列表时渲染什么；`null` 表示完全不渲染。不传显示默认空态提示。 */
  emptyState?: ReactNode;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [leavingIds, setLeavingIds] = useState<ReadonlySet<string>>(new Set());
  /**
   * 签收撞上同源主题页（409）：不报错了事，给两个出口——
   * 「并入该页」（先建后并，保住提案正文）与「仍然新建」（forceNewTopic）。
   * 方案 §4.6「任务台签收页直接给并入按钮」。
   */
  const [conflict, setConflict] = useState<{
    proposalId: string;
    info: TopicConflictInfo;
    edits?: { title?: string; content?: string };
  } | null>(null);

  const groups = useMemo<ProposalGroup[]>(() => {
    const map = new Map<string, ProposalGroup>();
    for (const proposal of proposals) {
      const key = groupByTask ? proposal.taskId : "__all__";
      const group = map.get(key) ?? {
        taskId: proposal.taskId,
        taskLabel: proposal.taskLabel,
        taskGoal: proposal.taskGoal,
        items: [],
      };
      group.items.push(proposal);
      map.set(key, group);
    }
    return [...map.values()];
  }, [proposals, groupByTask]);

  async function refreshAfterExit(ids: string[]) {
    if (ids.length > 0) {
      setLeavingIds((current) => new Set([...current, ...ids]));
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    if (onChanged) {
      await onChanged(ids);
      // 非 RSC 场景组件不会重挂：刷完数据后清掉退出态，剩下的项恢复可操作。
      setLeavingIds((current) => {
        const next = new Set(current);
        for (const id of ids) next.delete(id);
        return next;
      });
    } else {
      router.refresh();
    }
  }

  async function act(
    id: string,
    action: "accept" | "reject",
    options?: { title?: string; content?: string; reason?: RejectReason },
  ) {
    setBusy(id);
    try {
      if (action === "accept") {
        const result = await acceptProposal(
          id,
          {
            ...(options?.title !== undefined ? { title: options.title } : {}),
            ...(options?.content !== undefined ? { content: options.content } : {}),
          },
          { returnConflict: true },
        );
        if (result.status === "conflict" && result.conflict) {
          setConflict({
            proposalId: id,
            info: result.conflict,
            edits:
              options?.title !== undefined || options?.content !== undefined
                ? { title: options?.title, content: options?.content }
                : undefined,
          });
          return;
        }
        if (result.status === "stale") {
          toast.info("提案已失效，可在任务详情里基于最新版重跑");
        } else {
          toast.success("提案已签收");
        }
      } else {
        await rejectProposal(id, options?.reason);
        toast.success("提案已拒绝");
      }
      await refreshAfterExit([id]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  }

  /** 409 出口：先按 forceNewTopic 建出提案正文，再把它并进已有的同源主题页。 */
  async function resolveConflict(mode: "merge" | "force"): Promise<void> {
    if (!conflict) return;
    const { proposalId, info, edits } = conflict;
    setBusy(proposalId);
    try {
      const result = await acceptProposal(proposalId, edits, { forceNewTopic: true });
      if (mode === "merge" && result.docId) {
        await mergeAcceptedTopic(result.docId, info.docId);
        toast.success(`已并入《${info.title}》`);
      } else {
        toast.success("已按你的选择仍然新建");
      }
      setConflict(null);
      await refreshAfterExit([proposalId]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "处理失败，请稍后重试");
    } finally {
      setBusy(null);
    }
  }

  async function batchAccept(ids: string[]) {
    setBusy("batch");
    try {
      const results = await acceptProposalsBatch(ids);
      const ok = results.filter((r) => r.status === "accepted").length;
      const stale = results.filter((r) => r.status === "stale").length;
      const failed = results.length - ok - stale;
      const message = `批量签收完成：接受 ${ok} 条${stale ? `，失效 ${stale} 条` : ""}${
        failed ? `，失败 ${failed} 条` : ""
      }。`;
      if (failed > 0) toast.warning(message);
      else toast.success(message);
      const processedIds = results
        .filter((result) => result.status === "accepted" || result.status === "stale")
        .map((result) => result.id);
      await refreshAfterExit(processedIds);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "批量签收失败");
    } finally {
      setBusy(null);
    }
  }

  if (proposals.length === 0) {
    if (emptyState === null) return null;
    return (
      emptyState ?? (
        <div className="rounded-xl border border-dashed border-foreground/15 px-3 py-3 text-xs text-muted-foreground">
          没有待签收的提案。在对话里让 AI 整理一下，结果会出现在这里。
        </div>
      )
    );
  }

  return (
    <div className="space-y-4">
      {conflict ? (
        <div className="rounded-xl border border-brand/30 bg-brand/5 px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <GitMerge className="size-3.5 text-brand" aria-hidden />
            已存在同源主题页《{conflict.info.title}》
          </p>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            {conflict.info.matchedBy === "source"
              ? `来源重合 ${conflict.info.similarity?.overlap ?? 0} 篇（Jaccard ${(conflict.info.similarity?.jaccard ?? 0).toFixed(2)}）。`
              : `标题相似 ${(conflict.info.similarity?.titleScore ?? 0).toFixed(2)}。`}
            推荐「并入该页」：先把提案正文落成新页再合并过去（来源 / 标签取并集，四节去重）。
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={busy === conflict.proposalId}
              onClick={() => void resolveConflict("merge")}
              className="inline-flex items-center gap-1 rounded-lg bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90 disabled:opacity-50"
            >
              <GitMerge className="size-3" aria-hidden />
              并入该页
            </button>
            <button
              type="button"
              disabled={busy === conflict.proposalId}
              onClick={() => void resolveConflict("force")}
              className="inline-flex items-center gap-1 rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-1 text-2xs text-foreground transition hover:border-foreground/25 disabled:opacity-50"
            >
              仍然新建
            </button>
            <button
              type="button"
              onClick={() => setConflict(null)}
              className="text-2xs text-muted-foreground transition hover:text-foreground"
            >
              取消
            </button>
          </div>
        </div>
      ) : null}
      {groups.map((group) => {
        const previews = group.items.filter((p) => !p.lowRisk);
        const lowRisk = group.items.filter((p) => p.lowRisk);
        return (
          <section
            key={group.taskId}
            className="space-y-3 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-200"
          >
            {groupByTask ? (
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-foreground/10 pb-1.5">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="text-xs font-medium text-foreground">{group.taskLabel}</span>
                  <span className="truncate text-3xs text-muted-foreground">
                    {group.taskGoal}
                  </span>
                </div>
                <a
                  href={`/tasks/${group.taskId}`}
                  className="shrink-0 text-3xs text-muted-foreground transition hover:text-foreground"
                >
                  任务详情 →
                </a>
              </div>
            ) : null}

            {previews.length > 0 ? (
              <ul className="space-y-3">
                {previews.map((proposal) => (
                  <ProposalCard
                    key={proposal.id}
                    proposal={proposal}
                    busy={busy === proposal.id}
                    leaving={leavingIds.has(proposal.id)}
                    onAccept={(edits) => void act(proposal.id, "accept", edits)}
                    onReject={(reason) => void act(proposal.id, "reject", { reason })}
                  />
                ))}
              </ul>
            ) : null}

            {lowRisk.length > 0 ? (
              <div>
                <div className="flex items-center justify-between">
                  <h3 className="text-3xs font-medium uppercase tracking-wider text-muted-foreground">
                    低风险建议 · {lowRisk.length} 条
                  </h3>
                  {lowRisk.length > 1 ? (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void batchAccept(lowRisk.map((p) => p.id))}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 bg-card px-2.5 py-1 text-2xs text-foreground transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-60"
                    >
                      {busy === "batch" ? <Loader2 className="size-3 animate-spin" /> : null}
                      全部接受
                    </button>
                  ) : null}
                </div>
                <ul className="mt-2 space-y-2">
                  {lowRisk.map((proposal) => (
                    <ProposalCard
                      key={proposal.id}
                      proposal={proposal}
                      busy={busy === proposal.id}
                      leaving={leavingIds.has(proposal.id)}
                      onAccept={() => void act(proposal.id, "accept")}
                      onReject={(reason) => void act(proposal.id, "reject", { reason })}
                      compact
                    />
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function ProposalCard({
  proposal,
  busy,
  leaving,
  onAccept,
  onReject,
  compact = false,
}: {
  proposal: PendingProposalView;
  busy: boolean;
  leaving: boolean;
  onAccept: (edits?: { title?: string; content?: string }) => void;
  onReject: (reason?: RejectReason) => void;
  compact?: boolean;
}) {
  const meta = KIND_META[proposal.kind] ?? { label: proposal.kind, icon: Tags };
  const Icon = meta.icon;
  const editable = Boolean(proposal.newDoc || proposal.merge || proposal.edit);
  const initialTitle =
    proposal.newDoc?.title ??
    proposal.merge?.title ??
    proposal.edit?.title ??
    proposal.docTitle ??
    "";
  const initialContent =
    proposal.newDoc?.content ?? proposal.merge?.content ?? proposal.edit?.proposedContent ?? "";
  const draft = proposal.newDoc ?? proposal.merge;

  // 对话里（有聊天工作台上下文）→ 全文交给右栏「产出」预览 / 编辑；
  // 工作台与任务详情没有右栏，保持就地展开。
  const workspace = useOptionalChatWorkspace();

  // 就地编辑草稿：初始值就是提案值；改没改在提交时判定。
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(initialTitle);
  const [content, setContent] = useState(initialContent);
  const [showReject, setShowReject] = useState(false);

  const accept = () => {
    if (!editing) {
      onAccept();
      return;
    }
    onAccept({
      ...(title !== initialTitle ? { title } : {}),
      ...(content !== initialContent ? { content } : {}),
    });
  };

  return (
    <li
      aria-busy={busy}
      className={`grid motion-safe:transition-[grid-template-rows] motion-safe:duration-200 motion-safe:ease-out ${
        leaving
          ? "pointer-events-none grid-rows-[0fr] motion-safe:animate-out motion-safe:fade-out-0"
          : "grid-rows-[1fr] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1"
      }`}
    >
      <div
        className={`min-h-0 overflow-hidden ${
          compact
            ? "flex items-start gap-3 rounded-xl border border-foreground/10 bg-card/60 px-3 py-2.5"
            : "flex items-start gap-3 rounded-xl border border-foreground/10 bg-card px-4 py-3 shadow-panel"
        }`}
      >
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-2xs uppercase tracking-wider text-muted-foreground">
            {meta.label}
          </span>
          <span className="text-3xs text-muted-foreground/70">{proposal.timeLabel}</span>
        </div>

        {proposal.broken ? (
          <p className="mt-1 text-xs text-destructive">提案内容损坏，无法应用——请拒绝它。</p>
        ) : draft ? (
          <div className="mt-1">
            {editing ? (
              <>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={60}
                  className="w-full rounded-lg border border-foreground/15 bg-background/60 px-2 py-1 text-sm font-medium text-foreground outline-none focus:border-primary/60"
                />
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  rows={8}
                  className="mt-1.5 w-full resize-y rounded-lg border border-foreground/15 bg-background/60 px-2 py-1.5 text-xs leading-relaxed text-foreground outline-none focus:border-primary/60"
                />
              </>
            ) : (
              <>
                <p className="text-sm font-medium text-foreground">{draft.title}</p>
                <p className="mt-0.5 text-2xs text-muted-foreground">
                  {proposal.newDoc?.docKind ? `${proposal.newDoc.docKind} · ` : ""}
                  {draft.tags.length > 0 ? `#${draft.tags.join(" #")} · ` : ""}
                  {proposal.merge
                    ? `合并 ${proposal.merge.sourceCount} 篇草稿`
                    : "正式文档"}
                </p>
                {proposal.merge ? (
                  <p className="mt-1 text-3xs leading-relaxed text-muted-foreground">
                    来源：
                    {proposal.merge.sourceTitles.join("、")}（合并后来源文档保留，不会自动删除）
                  </p>
                ) : null}
                {workspace ? (
                  <button
                    type="button"
                    onClick={() => workspace.openProposal(proposal.id)}
                    className="mt-1 inline-flex items-center gap-1 text-2xs text-brand hover:underline"
                    title="在右侧栏打开这篇提案，可读全文并编辑后签收"
                  >
                    在右栏查看全文（{draft.content.length} 字）
                  </button>
                ) : (
                  <details className="group mt-1">
                    <summary className="cursor-pointer text-2xs text-brand hover:underline">
                      展开全文（{draft.content.length} 字）
                    </summary>
                    <div className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-foreground/10 bg-muted/30 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground">
                      {draft.content}
                    </div>
                  </details>
                )}
              </>
            )}
          </div>
        ) : proposal.edit ? (
          <div className="mt-1">
            <p className="truncate text-2xs text-muted-foreground">
              {proposal.docTitle ?? "（目标文档已不可见）"}
              {proposal.edit.title ? ` → 《${proposal.edit.title}》` : ""}
            </p>
            <p className="mt-0.5 text-3xs tabular-nums text-muted-foreground/70">
              <span className="text-emerald-600">+{proposal.edit.added}</span>
              <span className="mx-1 text-muted-foreground/50">/</span>
              <span className="text-destructive">-{proposal.edit.removed}</span>
              {proposal.edit.truncated ? "（变更过大，仅展示前段）" : "（完整 diff）"}
            </p>
            {editing ? (
              <>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={120}
                  placeholder="标题"
                  className="mt-1.5 w-full rounded-lg border border-foreground/15 bg-background/60 px-2 py-1 text-xs text-foreground outline-none focus:border-primary/60"
                />
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  rows={10}
                  className="mt-1.5 w-full resize-y rounded-lg border border-foreground/15 bg-background/60 px-2 py-1.5 font-mono text-3xs leading-relaxed text-foreground outline-none focus:border-primary/60"
                />
              </>
            ) : proposal.edit.lines.length > 0 ? (
              <div className="mt-1 max-h-80 overflow-auto rounded-lg border border-foreground/10 bg-muted/30 px-2 py-1.5 font-mono text-3xs leading-relaxed">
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
            <p className="truncate text-2xs text-muted-foreground">
              {proposal.docTitle ?? "（目标文档已不可见）"}
            </p>
            <ul className="mt-0.5 space-y-0.5">
              {proposal.links.map((link) => (
                <li key={link.targetTitle} className="text-xs text-foreground">
                  <span className="text-brand">[[{link.targetTitle}]]</span>
                  {link.reason ? (
                    <span className="text-3xs text-muted-foreground"> — {link.reason}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : proposal.tags ? (
          <div className="mt-1 text-xs text-foreground">
            <p className="truncate text-2xs text-muted-foreground">
              {proposal.docTitle ?? "（目标文档已不可见）"}
            </p>
            <p className="mt-0.5 flex flex-wrap gap-1">
              {proposal.tags.add.map((tag) => (
                <span
                  key={`a-${tag}`}
                  className="rounded border border-brand/40 bg-brand/10 px-1.5 py-0.5 text-3xs text-brand"
                >
                  +{tag}
                </span>
              ))}
              {proposal.tags.remove.map((tag) => (
                <span
                  key={`r-${tag}`}
                  className="rounded border border-foreground/15 bg-muted/40 px-1.5 py-0.5 text-3xs text-muted-foreground line-through"
                >
                  {tag}
                </span>
              ))}
            </p>
          </div>
        ) : proposal.move ? (
          <p className="mt-1 text-xs text-foreground">
            <span className="text-muted-foreground">
              {proposal.docTitle ?? "（目标文档已不可见）"}
            </span>
            <span className="mx-1.5 text-muted-foreground">→</span>
            {proposal.move.folderPath || "顶层"}
          </p>
        ) : proposal.structure ? (
          <div className="mt-1 space-y-1">
            <p className="text-xs leading-relaxed text-foreground">{proposal.structure.summary}</p>
            {proposal.structure.creates.length > 0 ? (
              <ul className="space-y-0.5 text-2xs text-muted-foreground">
                {proposal.structure.creates.map((create) => (
                  <li key={`create-${create.title}`} className="truncate">
                    <span className="text-emerald-600">+ 新建</span> 《{create.title}》
                    <span className="mx-1 text-muted-foreground/60">→</span>
                    {create.parentLabel}
                  </li>
                ))}
              </ul>
            ) : null}
            {proposal.structure.moves.length > 0 ? (
              <ul className="space-y-0.5 text-2xs text-muted-foreground">
                {proposal.structure.moves.map((move) => (
                  <li key={`move-${move.documentId}`} className="truncate">
                    {move.title}
                    <span className="mx-1 text-muted-foreground/60">→</span>
                    {move.parentLabel}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="text-3xs text-muted-foreground/70">
              整条提案一次签收后生效；锁定的节点会被自动跳过。
            </p>
          </div>
        ) : null}

        {proposal.rationale ? (
          <p className="mt-1.5 line-clamp-2 text-2xs leading-relaxed text-muted-foreground/80">
            理由：{proposal.rationale}（{proposal.taskGoal}）
          </p>
        ) : null}

        {editable && !editing ? (
          <button
            type="button"
            disabled={busy || leaving}
            onClick={() => setEditing(true)}
            className="mt-2 inline-flex items-center gap-1 text-3xs text-muted-foreground transition hover:text-foreground"
          >
            <PencilLine className="size-3" />
            编辑后接受
          </button>
        ) : null}

      </div>

      <div className="flex w-28 shrink-0 flex-col gap-1.5">
        {editing ? (
          <>
            <button
              type="button"
              disabled={busy || leaving}
              onClick={accept}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
            >
              {busy ? <Loader2 className="size-3 animate-spin" /> : null}
              保存并接受
            </button>
            <button
              type="button"
              disabled={busy || leaving}
              onClick={() => {
                setEditing(false);
                setTitle(initialTitle);
                setContent(initialContent);
              }}
              className="rounded-lg border border-foreground/12 px-2.5 py-1 text-2xs text-muted-foreground transition hover:text-foreground"
            >
              取消编辑
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={busy || leaving}
              onClick={accept}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
            >
              {busy ? <Loader2 className="size-3 animate-spin" /> : null}
              {draft ? "接受并转正" : "接受"}
            </button>
            <button
              type="button"
              disabled={busy || leaving}
              onClick={() => setShowReject((v) => !v)}
              className="rounded-lg border border-foreground/12 px-2.5 py-1 text-2xs text-muted-foreground transition hover:border-destructive/40 hover:text-destructive disabled:cursor-wait disabled:opacity-60"
            >
              拒绝
            </button>
          </>
        )}

        {showReject ? (
          <div className="rounded-lg border border-foreground/12 bg-card p-1.5">
            <div className="flex items-center justify-between px-0.5 pb-1">
              <span className="text-3xs text-muted-foreground">拒绝原因</span>
              <button
                type="button"
                onClick={() => setShowReject(false)}
                className="text-muted-foreground hover:text-foreground"
                aria-label="关闭"
              >
                <X className="size-3" />
              </button>
            </div>
            <div className="flex flex-col gap-0.5">
              {REJECT_REASONS.map((reason) => (
                <button
                  key={reason}
                  type="button"
                  disabled={busy || leaving}
                  onClick={() => onReject(reason)}
                  className="rounded px-1.5 py-1 text-left text-3xs text-muted-foreground transition hover:bg-muted/60 hover:text-foreground disabled:opacity-50"
                >
                  {REJECT_REASON_LABELS[reason]}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      </div>
    </li>
  );
}
