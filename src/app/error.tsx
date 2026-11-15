"use client";

import { useEffect } from "react";
import { DatabaseZap, RefreshCw } from "lucide-react";

/**
 * 路由级错误边界（App Router 约定文件）：渲染途中的任何异常都会落在这里，
 * 不再裸抛 Prisma / 框架错误页。
 *
 * 为什么不做"降级成空数据"：知识库应用里"0 篇文档"会被用户当成**数据丢了**，
 * 比报错恐慌得多；且静默失败违反仓库规矩（AGENTS §5.9：静默路径必须留痕）。
 * 正确形态是错误**可见、可重试、可行动**——尤其数据库连不上这种最常见的
 * 自托管故障，直接把启动命令给出来。
 *
 * 注意：error.tsx 只兜渲染路径；API 路由有自己的 jsonError，互不覆盖。
 * dev 模式下 Next 的错误浮层仍会出现（那是开发工具），生产构建只有这页。
 */

/** 数据库连不上（Prisma P1001 等）的特征串：给出可行动的启动指引。 */
function isDatabaseError(message: string): boolean {
  return (
    message.includes("Can't reach database server") ||
    message.includes("P1001") ||
    message.includes("Timed out fetching a new connection")
  );
}

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Next 约定：边界里必须自行上报（生产排错靠它，digest 对应服务端日志）。
    console.error(error);
  }, [error]);

  const dbDown = isDatabaseError(error.message);

  return (
    <main className="flex min-h-svh items-center justify-center px-6">
      <div className="w-full max-w-md rounded-2xl border border-foreground/10 bg-card px-6 py-8 text-center shadow-panel">
        <span className="mx-auto mb-4 flex size-11 items-center justify-center rounded-full bg-foreground/[0.06] text-foreground/60">
          <DatabaseZap className="size-5" aria-hidden />
        </span>

        {dbDown ? (
          <>
            <h1 className="text-base font-medium text-foreground">
              数据库还没连上
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              Loom 的数据都在本地 PostgreSQL 里（Docker 容器 loom-db）。
              容器没启动时页面起不来，你的数据不受影响。
            </p>
            {/* 可行动：最常见的两条恢复路径直接给命令，复制即可用。 */}
            <pre className="mt-4 overflow-x-auto rounded-lg bg-secondary px-4 py-3 text-left text-xs leading-relaxed text-foreground/80">
              docker compose up -d{"\n"}pnpm db:status
            </pre>
            <p className="mt-2 text-xs text-muted-foreground">
              启动后点下面的按钮重试，不用重启 dev 服务。
            </p>
          </>
        ) : (
          <>
            <h1 className="text-base font-medium text-foreground">
              页面出错了
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              渲染这页时遇到异常，可以重试一次。问题持续时把下面的错误信息带去排查。
            </p>
            <pre className="mt-4 max-h-32 overflow-auto rounded-lg bg-secondary px-4 py-3 text-left text-xs leading-relaxed text-foreground/80">
              {error.message}
            </pre>
          </>
        )}

        <button
          type="button"
          onClick={reset}
          className="mt-5 inline-flex items-center gap-2 rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
        >
          <RefreshCw className="size-3.5" aria-hidden />
          重试
        </button>
        {error.digest ? (
          <p className="mt-3 font-mono text-[10px] text-muted-foreground/70">
            digest: {error.digest}
          </p>
        ) : null}
      </div>
    </main>
  );
}
