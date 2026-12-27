import Link from "next/link";
import { CircleAlert, History, ShieldCheck } from "lucide-react";

import { AppShell } from "@/components/layout/AppShell";
import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { WikiIssueActions } from "@/components/wiki/WikiIssueActions";
import { MergeTopicDialog } from "@/components/wiki/MergeTopicDialog";
import { formatRelativeTime } from "@/lib/format";
import { redirectToLogin, sessionUser } from "@/lib/session";
import { lintIssueKindLabel } from "@/lib/wiki/lint";
import { loadWikiIssues } from "@/lib/wiki/issues";
import {
  ISSUE_TIER_HINTS,
  WIKI_ISSUE_TIER_LABELS,
  WIKI_ISSUE_STATUSES,
  WIKI_ISSUE_STATUS_LABELS,
  isWikiIssueStatus,
  parseIssueSignature,
  type WikiIssueTier,
} from "@/lib/wiki/issues-pure";
import { cn } from "@/lib/utils";

/**
 * 体检问题清单 /docs/wiki/issues（批 3 A4）。
 *
 * 一次只回答一个问题：**现在哪些问题还没处理**。按档位分组（L0 可自动修复 /
 * L1 需签收提案 / L2 只记录），每页只列当前状态的前 100 条，超出的如实标注。
 * 动作只有三个：忽略（写原因）/ 已处理 / 重新打开——不改文档、不派任务。
 */
export const dynamic = "force-dynamic";

const STATUS_TABS = WIKI_ISSUE_STATUSES;
const TIER_ORDER: readonly WikiIssueTier[] = ["L0", "L1", "L2"];

export default async function WikiIssuesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; tier?: string }>;
}) {
  const params = await searchParams;
  const status = isWikiIssueStatus(params.status) ? params.status : "open";
  const user = await sessionUser();
  if (!user) return redirectToLogin(`/docs/wiki/issues?status=${status}`);

  const bundle = await loadWikiIssues(user.id, { status });
  const byTier = TIER_ORDER.map((tier) => ({
    tier,
    items: bundle.items.filter((issue) => issue.tier === tier),
  })).filter((group) => group.items.length > 0);
  const flat = status === "open" ? byTier : [{ tier: null as WikiIssueTier | null, items: bundle.items }];

  return (
    <AppShell>
      <KnowledgeChrome breadcrumb={[{ label: "知识库", href: "/docs/wiki" }, { label: "体检问题" }]} />
      <main className="mx-auto w-full max-w-3xl space-y-4 px-4 py-6">
        <header>
          <h1 className="text-sm font-medium text-foreground">体检问题</h1>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            每周体检把问题记成一条可追踪的记录，而不是一次性报告。L0 只碰可逆元数据（归位可在索引结构整批撤销），
            L1 只产待签收提案，L2 只记录——正文永远不会被自动改动。
          </p>
        </header>

        <nav className="flex flex-wrap items-center gap-1.5" aria-label="按状态筛选">
          {STATUS_TABS.map((tab) => (
            <Link
              key={tab}
              href={`/docs/wiki/issues?status=${tab}`}
              aria-current={tab === status ? "page" : undefined}
              className={cn(
                "inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-2xs transition",
                tab === status
                  ? "border-brand/40 bg-brand/10 text-brand"
                  : "border-foreground/10 bg-card text-muted-foreground hover:text-foreground",
              )}
            >
              {WIKI_ISSUE_STATUS_LABELS[tab]}
              <span className="tabular-nums">{bundle.counts[tab]}</span>
            </Link>
          ))}
        </nav>

        {bundle.truncated ? (
          <p className="rounded-lg border border-foreground/10 bg-muted/30 px-3 py-2 text-2xs leading-relaxed text-muted-foreground">
            本页只列出前 {bundle.items.length} 条；处理完刷新后会补上其余问题。
          </p>
        ) : null}

        {bundle.items.length === 0 ? (
          <p className="rounded-xl border border-foreground/10 bg-card/60 px-4 py-6 text-center text-2xs text-muted-foreground">
            {status === "open"
              ? "没有待处理的体检问题。下次体检（或手动跑 lint_audit）会自动更新这份清单。"
              : `没有「${WIKI_ISSUE_STATUS_LABELS[status]}」的问题。`}
          </p>
        ) : (
          <div className="space-y-4">
            {flat.map((group) => (
              <section key={group.tier ?? "all"} className="space-y-2">
                {group.tier ? (
                  <div>
                    <h2 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      {group.tier === "L0" ? (
                        <ShieldCheck className="size-3.5 text-brand" aria-hidden />
                      ) : group.tier === "L1" ? (
                        <CircleAlert className="size-3.5 text-muted-foreground" aria-hidden />
                      ) : (
                        <History className="size-3.5 text-muted-foreground" aria-hidden />
                      )}
                      {group.tier} · {WIKI_ISSUE_TIER_LABELS[group.tier]}（{group.items.length}）
                    </h2>
                    <p className="mt-0.5 text-3xs leading-relaxed text-muted-foreground">
                      {ISSUE_TIER_HINTS[group.tier]}
                    </p>
                  </div>
                ) : null}

                <ul className="space-y-2">
                  {group.items.map((issue) => (
                    <li
                      key={issue.id}
                      className="rounded-xl border border-foreground/10 bg-card px-3 py-2.5"
                    >
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={`/docs/${issue.docId}`}
                              className="min-w-0 truncate text-xs text-foreground transition hover:text-brand"
                            >
                              {issue.title || "（无标题文档）"}
                            </Link>
                            <span className="shrink-0 rounded border border-foreground/10 px-1 text-3xs text-muted-foreground">
                              {lintIssueKindLabel(issue.kind)}
                            </span>
                            <span
                              className={cn(
                                "shrink-0 rounded px-1 text-3xs",
                                issue.tier === "L0"
                                  ? "bg-brand/10 text-brand"
                                  : "bg-muted/50 text-muted-foreground",
                              )}
                            >
                              {issue.tier}
                            </span>
                          </div>
                          <ul className="mt-1 space-y-0.5">
                            {issue.reasons.slice(0, 4).map((reason) => (
                              <li key={reason} className="text-2xs leading-relaxed text-muted-foreground">
                                {reason}
                              </li>
                            ))}
                            {issue.reasons.length > 4 ? (
                              <li className="text-3xs text-muted-foreground">
                                另有 {issue.reasons.length - 4} 条判据
                              </li>
                            ) : null}
                          </ul>
                          {issue.ignoredReason ? (
                            <p className="mt-1 text-3xs text-muted-foreground">
                              忽略原因：{issue.ignoredReason}
                            </p>
                          ) : null}
                          {issue.fixBatchId ? (
                            <p className="mt-1 text-3xs text-muted-foreground">
                              已自动修复（可在索引结构里按批次撤销）
                            </p>
                          ) : null}
                        </div>
                        <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
                          {formatRelativeTime(issue.lastSeenAt)}
                        </span>
                      </div>
                      <WikiIssueActions id={issue.id} status={issue.status} />
                      {/* 图片缺描述：直接跳到画廊的「缺描述」筛选，逐张生成（按张计费，人来点）。 */}
                      {issue.kind === "images_missing_caption" ? (
                        <div className="mt-1">
                          <Link
                            href={`/docs/gallery?topic=${encodeURIComponent(issue.docId)}&inbox=formal&caption=missing`}
                            className="inline-flex items-center gap-1 rounded-lg border border-foreground/10 px-2 py-1 text-2xs text-muted-foreground transition hover:text-foreground"
                          >
                            去画廊补描述
                          </Link>
                        </div>
                      ) : null}
                      {/* 重复主题页：直接打开合并预览（人工确认后执行，不产提案，§4.6）。 */}
                      {issue.kind === "duplicate_topic"
                        ? (() => {
                            const related = parseIssueSignature(issue.signature)?.relatedDocId;
                            return related ? (
                              <div className="mt-1">
                                <MergeTopicDialog
                                  fromId={issue.docId}
                                  fromTitle={issue.title || "（无标题主题页）"}
                                  defaultIntoId={related}
                                  label="合并修复"
                                />
                              </div>
                            ) : null;
                          })()
                        : null}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </main>
    </AppShell>
  );
}
