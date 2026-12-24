import Link from "next/link";
import { notFound } from "next/navigation";

import { AppHeader } from "@/components/layout/AppHeader";
import { AppShell } from "@/components/layout/AppShell";
import { readTrace, traceEnabled } from "@/lib/dev/trace";
import { redirectToLogin, sessionUser } from "@/lib/session";

/**
 * /dev/trace —— 检索 / 编译 trace（批 6，仅开发环境或 `LOOM_TRACE=1`）。
 *
 * 这不是产品页面：目标是回答"这次对话注入了什么、为什么少"，
 * 所以只展示形状（查询词、入选篇数、字数、丢弃数、编译触发原因与去向）。
 * 数据在进程内环形缓冲里，刷新即看；生产环境直接 404。
 */
export const dynamic = "force-dynamic";

function timeLabel(at: number): string {
  return new Date(at).toLocaleTimeString();
}

export default async function TracePage() {
  if (!traceEnabled()) notFound();
  const user = await sessionUser();
  if (!user) return redirectToLogin();

  const entries = readTrace(50);

  return (
    <AppShell>
      <AppHeader
        back={{ href: "/settings", title: "返回设置", history: true }}
        title="检索 / 编译 trace"
        maxWidth="max-w-4xl"
      />
      <main className="mx-auto max-w-4xl px-4 py-8">
        <div className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
          <h1 className="text-sm font-medium text-foreground">最近 50 次检索 / 编译</h1>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            进程内环形缓冲，只记结构与计数（不记正文）。多进程部署下每个进程各有一份；
            生产环境默认关闭（`LOOM_TRACE=1` 可临时开启）。
          </p>
        </div>

        {entries.length === 0 ? (
          <p className="mt-6 rounded-xl border border-dashed border-foreground/15 px-4 py-8 text-center text-xs text-muted-foreground">
            还没有记录。发一条对话或触发一次编译后再回来。
          </p>
        ) : (
          <ul className="mt-4 space-y-2">
            {entries.map((entry, index) => (
              <li
                key={`${entry.at}-${index}`}
                className="rounded-xl border border-foreground/10 bg-card px-3 py-2"
              >
                <div className="flex flex-wrap items-baseline gap-2 text-2xs">
                  <span className="rounded bg-foreground/[0.06] px-1.5 py-0.5 text-3xs text-muted-foreground">
                    {entry.kind === "retrieval" ? "检索" : "编译"}
                  </span>
                  <span className="text-3xs text-muted-foreground/70">{timeLabel(entry.at)}</span>
                  {entry.kind === "retrieval" ? (
                    <span className="min-w-0 flex-1 truncate text-foreground/90">
                      {entry.query || "（空查询）"}
                    </span>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-foreground/90">
                      {entry.tag} · {entry.reason || "unknown"}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-3xs leading-relaxed text-muted-foreground">
                  {entry.kind === "retrieval" ? (
                    <>
                      mode={entry.mode} · 编译页 {entry.pages} · 原始 {entry.rawDocs} · 注入{" "}
                      {entry.chars} 字符 · 丢弃 {entry.droppedChunks} 片段 / {entry.droppedDocs} 篇
                    </>
                  ) : (
                    <>
                      {entry.outcome} · 覆盖 {entry.docs} 篇
                    </>
                  )}
                </p>
                {entry.kind === "retrieval" && entry.docIds.length > 0 ? (
                  <p className="mt-1 flex flex-wrap gap-1">
                    {entry.docIds.slice(0, 6).map((id) => (
                      <Link
                        key={id}
                        href={`/docs/${id}`}
                        className="rounded border border-foreground/10 px-1 py-0.5 text-3xs text-muted-foreground transition hover:border-brand/40 hover:text-foreground"
                      >
                        {id.slice(0, 8)}
                      </Link>
                    ))}
                    {entry.docIds.length > 6 ? (
                      <span className="text-3xs text-muted-foreground/60">
                        +{entry.docIds.length - 6}
                      </span>
                    ) : null}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </main>
    </AppShell>
  );
}
