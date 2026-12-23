import Link from "next/link";
import { notFound } from "next/navigation";

import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { ProposalReview, type PendingProposalView } from "@/components/tasks/ProposalReview";
import {
  StaleProposalList,
  type StaleProposalItem,
} from "@/components/tasks/StaleProposalList";
import { TaskCancelButton } from "@/components/tasks/TaskCancelButton";
import { TaskRerunButton } from "@/components/tasks/TaskRerunButton";
import { prisma } from "@/lib/db";
import { loadVisibility, loadVisibleDocSnippets } from "@/lib/documents/access";
import { folderPath } from "@/lib/documents/folders";
import { formatRelativeTime } from "@/lib/format";
import { redirectToLogin, sessionUser } from "@/lib/session";
import {
  KIND_LABELS,
  PROPOSAL_KIND_LABELS,
  parseBudget,
  parseJsonObject,
  type ProposalKind,
  type TaskKind,
  type TaskStats,
} from "@/lib/agent/types";
import {
  parseProposalPayload,
  type MergePayload,
  type WikiStructurePayload,
  type NewDocPayload,
} from "@/lib/agent/proposals";
import { proposalStatusMeta } from "@/lib/agent/proposal-status";
import { describeTaskResult, taskHasNoOutput } from "@/lib/agent/results";
import { taskStatusMeta } from "@/lib/agent/task-status";
import { toPendingProposalView } from "@/lib/agent/views";

/**
 * 任务详情 /tasks/[id]（优化建议 §3.4，B2）。
 *
 * 列表页回答"有哪些任务"，这一页回答"这次任务到底做了什么"：
 * 目标、状态、预算消耗、失败原因 / 部分完成说明，以及它产出的全部提案
 * （待签收 / 失效 / 已处理）。审阅仍然只在提案制之内——这里不绕过签收。
 */
export const dynamic = "force-dynamic";

export default async function TaskDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await sessionUser();
  if (!user) return redirectToLogin(`/tasks/${id}`);

  const task = await prisma.agentTask.findFirst({ where: { id, ownerId: user.id } });
  if (!task) notFound();

  const [proposals, folderRows, vis] = await Promise.all([
    prisma.agentProposal.findMany({
      where: { taskId: task.id, ownerId: user.id },
      orderBy: { createdAt: "asc" },
    }),
    prisma.folder.findMany({
      where: { ownerId: user.id },
      select: { id: true, name: true, parentId: true, order: true },
    }),
    loadVisibility(user.id),
  ]);

  const targetIds = [
    ...new Set(proposals.map((row) => row.targetDocId).filter((x): x is string => Boolean(x))),
  ];
  const mergeSourceIds = proposals
    .filter((row) => row.kind === "merge")
    .flatMap((row) => {
      const payload = parseProposalPayload(row.kind, row.payload) as MergePayload | null;
      return payload?.sourceDocIds ?? [];
    });
  // 索引结构调整提案引用的是索引 / 主题文档 id：审阅时要能看懂"谁移到哪"。
  const structureDocIds = proposals
    .filter((row) => row.kind === "wiki_structure")
    .flatMap((row) => {
      const payload = parseProposalPayload(row.kind, row.payload) as WikiStructurePayload | null;
      if (!payload) return [];
      return [
        ...payload.moves.flatMap((move) => [
          move.documentId,
          ...(move.parentId ? [move.parentId] : []),
        ]),
        ...payload.creates.flatMap((create) => (create.parentId ? [create.parentId] : [])),
      ];
    });
  const docLookupIds = [...new Set([...targetIds, ...mergeSourceIds, ...structureDocIds])];
  const docById = await loadVisibleDocSnippets(vis, docLookupIds);
  const folderPathOf = (fid: string | null): string =>
    fid
      ? folderPath(folderRows, fid)
          .map((node) => node.name)
          .join("/")
      : "";

  const pendingRows = proposals.filter((row) => row.status === "pending");
  const pendingViews: PendingProposalView[] = pendingRows.map((row) =>
    toPendingProposalView({
      row,
      task,
      doc: row.targetDocId ? docById.get(row.targetDocId) : undefined,
      folderPathOf,
      docTitleOf: (docId) => docById.get(docId)?.title,
    }),
  );

  const titleOf = (row: (typeof proposals)[number]): string => {
    const payload = parseProposalPayload(row.kind, row.payload);
    if (payload && (row.kind === "new_doc" || row.kind === "merge")) {
      return (payload as NewDocPayload | MergePayload).title;
    }
    if (payload && row.kind === "wiki_structure") {
      return (payload as WikiStructurePayload).summary;
    }
    if (row.targetDocId) return docById.get(row.targetDocId)?.title ?? "（目标文档已不可见）";
    return "（无标题）";
  };

  const staleItems: StaleProposalItem[] = proposals
    .filter((row) => proposalStatusMeta(row.status).group === "expired")
    .map((row) => ({
      id: row.id,
      kindLabel: PROPOSAL_KIND_LABELS[row.kind as ProposalKind] ?? row.kind,
      title: titleOf(row),
      timeLabel: formatRelativeTime(row.createdAt.getTime()),
    }));

  const history = proposals.filter(
    (row) => proposalStatusMeta(row.status).group === "decided",
  );

  const kind = task.kind as TaskKind;
  const budget = parseBudget(task.budget, kind);
  const output = parseJsonObject(task.output);
  const stats = (output.stats ?? {}) as Partial<TaskStats>;
  const summary = typeof output.summary === "string" ? output.summary : null;

  // 任务产出：优先已签收的 new_doc（报告 / 主题页 / 简报），其次 edit_doc 落库的文档。
  const deliverableProposal =
    proposals.find((row) => row.status === "accepted" && row.kind === "new_doc" && row.appliedDocId) ??
    proposals.find((row) => row.status === "accepted" && (row.appliedDocId || row.targetDocId));
  const deliverableDocId =
    deliverableProposal?.appliedDocId ?? deliverableProposal?.targetDocId ?? null;
  const result = describeTaskResult({
    kind,
    status: task.status,
    taskId: task.id,
    pendingProposals: pendingViews.length,
    deliverableDocId,
  });
  // 完成但无产出（M14）：如实标注并给重跑入口，不按成功展示。
  const noOutput = taskHasNoOutput({
    status: task.status,
    pendingProposals: pendingViews.length,
    deliverableDocId,
  });

  return (
    <AppShell>
      <AppHeader
        back={{ href: "/today?view=all", title: "回到工作台" }}
        title={`${KIND_LABELS[kind] ?? kind} · 详情`}
        titleExtra={
          <span className="shrink-0 rounded border border-foreground/15 px-1.5 py-0.5 text-3xs text-muted-foreground">
            {task.supersededByTaskId ? "已重试" : taskStatusMeta(task.status).label}
          </span>
        }
      />

      <main className="mx-auto max-w-4xl px-4 py-8">
        {result ? (
          <section className="mb-6 rounded-xl border border-foreground/10 bg-card px-4 py-3 shadow-panel">
            <p className="text-3xs uppercase tracking-wider text-muted-foreground">任务产出</p>
            <p className="mt-1 text-sm text-foreground">{result.text}</p>
            {result.href !== `/tasks/${task.id}` ? (
              <Link
                href={result.href}
                className="mt-1.5 inline-flex text-xs font-medium text-brand hover:underline"
              >
                {result.cta} →
              </Link>
            ) : null}
          </section>
        ) : null}

        <section className="rounded-2xl border border-foreground/10 bg-card px-5 py-4 shadow-panel">
          <p className="text-3xs uppercase tracking-wider text-muted-foreground">任务目标</p>
          <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-foreground">
            {task.goal}
          </p>

          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-3xs text-muted-foreground">
            <span>创建于 {formatRelativeTime(task.createdAt.getTime())}</span>
            <span className="tabular-nums">
              步骤 {stats.steps ?? 0}/{budget.maxSteps}
            </span>
            <span className="tabular-nums">
              {stats.tokens ?? 0} tok · {formatMs(stats.ms ?? 0)}
            </span>
            {task.status === "queued" && !task.supersededByTaskId ? (
              <TaskCancelButton taskId={task.id} />
            ) : null}
            {noOutput && !task.supersededByTaskId ? (
              <TaskRerunButton taskId={task.id} label="重新运行" />
            ) : null}
          </div>

          {task.supersededByTaskId ? (
            <p className="mt-3 rounded-lg border border-foreground/10 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              此任务已被重跑取代，不再计入待处理。
              <Link
                href={`/tasks/${task.supersededByTaskId}`}
                className="ml-1.5 font-medium text-brand hover:underline"
              >
                查看重试后的任务 →
              </Link>
            </p>
          ) : null}

          {task.status === "failed" && task.error ? (
            <p className="mt-3 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-3 py-2 text-xs text-destructive">
              {task.error}
            </p>
          ) : null}
          {summary ? (
            <p className="mt-3 rounded-lg border border-foreground/10 bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
              {summary}
            </p>
          ) : null}
        </section>

        <section id="review" className="mt-8">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">
            待签收 · {pendingViews.length}
          </h2>
          <div className="mt-3">
            <ProposalReview proposals={pendingViews} groupByTask={false} />
          </div>
        </section>

        {staleItems.length > 0 ? (
          <div className="mt-8">
            <StaleProposalList items={staleItems} />
          </div>
        ) : null}

        {history.length > 0 ? (
          <section className="mt-8">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">已处理</h2>
            <ul className="mt-2 space-y-1.5">
              {history.map((row) => (
                <li
                  key={row.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-foreground/10 bg-card/60 px-3 py-1.5"
                >
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="shrink-0 rounded border border-foreground/12 px-1.5 py-0.5 text-3xs text-muted-foreground">
                      {PROPOSAL_KIND_LABELS[row.kind as ProposalKind] ?? row.kind}
                    </span>
                    <span className="truncate text-xs text-foreground">{titleOf(row)}</span>
                  </span>
                  <span className="shrink-0 text-3xs text-muted-foreground">
                    {proposalStatusMeta(row.status).label} · {formatRelativeTime(row.createdAt.getTime())}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <div className="mt-8">
          <Link
            href="/today?view=all"
            className="text-xs text-muted-foreground transition hover:text-foreground"
          >
            ← 回到工作台
          </Link>
        </div>
      </main>
    </AppShell>
  );
}

function formatMs(ms: number): string {
  if (ms <= 0) return "—";
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 60_000)}min`;
}
