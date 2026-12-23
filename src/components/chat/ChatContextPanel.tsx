"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  BookOpen,
  ExternalLink,
  FileText,
  Inbox,
  Link2,
  Loader2,
  Quote,
} from "lucide-react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { taskStatusDotClass } from "@/components/tasks/task-status-visual";
import { describeTaskResult, taskHasNoOutput } from "@/lib/agent/results";
import { isInFlightTaskStatus, taskStatusMeta } from "@/lib/agent/task-status";
import type { TaskKind } from "@/lib/agent/types";
import { formatFileSize } from "@/lib/chat/file-attachments";
import { DOC_REF_MODE_SHORT_LABELS } from "@/lib/chat/doc-refs";
import type { ConversationSource } from "@/lib/chat/conversation-sources";
import { formatRelativeTime } from "@/lib/format";
import {
  conversationOutputsKey,
  fetchConversationOutputs,
} from "@/lib/queries/documents";
import {
  fetchTaskBoard,
  taskBoardKey,
  type TaskBoardCard,
} from "@/lib/queries/tasks";

/**
 * 对话右栏「上下文」Tab：
 *   1. 后台任务——任务台全量读模型（活跃 + 最近历史），在跑任务按步骤显示进度并轮询；
 *   2. 当前对话产出——本对话沉淀的文档（草稿 + 正式），与文档界面同源；
 *   3. 来源——实时消息里的上传图片 / 文本文件 / 输入链接。
 *
 * 只做展示与跳转：任务状态分组、产出与结果文案、状态点样式全部复用领域层，
 * 不在这里另写一套口径。
 */

const TASK_POLL_MS = 5_000;

type ImageSource = Extract<ConversationSource, { kind: "image" }>;
type LinkSource = Extract<ConversationSource, { kind: "link" }>;
type FileSource = Extract<ConversationSource, { kind: "file" }>;
type DocSource = Extract<ConversationSource, { kind: "doc" }>;

export function ChatContextPanel({
  conversationId,
  sources,
}: {
  conversationId: string | null;
  sources: ConversationSource[];
}) {
  const [previewImage, setPreviewImage] = useState<ImageSource | null>(null);

  useEffect(() => {
    setPreviewImage(null);
  }, [conversationId]);

  const tasksQuery = useQuery({
    queryKey: taskBoardKey(),
    queryFn: ({ signal }) => fetchTaskBoard(signal),
    staleTime: 0,
    refetchOnMount: "always",
    // 有在跑 / 排队任务时 5s 轮询（对齐任务台自动刷新）；都收尾了就停。
    refetchInterval: (query) => {
      const board = query.state.data;
      return board && board.active.some((task) => isInFlightTaskStatus(task.status))
        ? TASK_POLL_MS
        : false;
    },
    refetchIntervalInBackground: false,
  });
  const board = tasksQuery.data;

  const outputsQuery = useQuery({
    queryKey: conversationOutputsKey(conversationId ?? ""),
    queryFn: ({ signal }) => fetchConversationOutputs(conversationId ?? "", signal),
    enabled: Boolean(conversationId),
    staleTime: 0,
    refetchOnMount: "always",
  });
  const outputs = outputsQuery.data ?? [];

  const images = sources.filter((item): item is ImageSource => item.kind === "image");
  const links = sources.filter((item): item is LinkSource => item.kind === "link");
  const files = sources.filter((item): item is FileSource => item.kind === "file");
  const docs = sources.filter((item): item is DocSource => item.kind === "doc");
  const sourceCount = images.length + links.length + files.length + docs.length;

  const activeTasks = board?.active ?? [];
  const actionTasks = activeTasks.filter((task) => {
    const group = taskStatusMeta(task.status).group;
    return group === "review" || group === "recoverable";
  });
  const progressTasks = activeTasks.filter((task) => isInFlightTaskStatus(task.status));
  const recentTasks = board?.recent ?? [];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6 pt-1">
      <div className="space-y-6">
        {/* 1. 后台任务：跨对话的全量任务台视图（无框内容流，靠留白与小标题区分） */}
        <section aria-labelledby="chat-context-tasks">
          <div className="flex items-center justify-between gap-2 px-1.5">
            <h3
              id="chat-context-tasks"
              className="text-2xs font-medium text-muted-foreground"
            >
              后台任务
            </h3>
            <div className="flex shrink-0 items-center gap-2 text-3xs text-muted-foreground/70">
              {board && board.inFlightCount > 0 ? (
                <span className="tabular-nums">{board.inFlightCount} 进行中</span>
              ) : null}
              <Link
                href="/today?view=all"
                className="transition hover:text-foreground"
              >
                全部任务 →
              </Link>
            </div>
          </div>

          {tasksQuery.isPending && !board ? (
            <p className="flex items-center gap-2 px-1.5 py-2 text-2xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              加载中…
            </p>
          ) : null}
          {tasksQuery.error ? (
            <p className="mx-1.5 mt-1.5 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-2 py-1.5 text-2xs text-destructive">
              {tasksQuery.error.message}
            </p>
          ) : null}

          {board ? (
            <>
              {activeTasks.length === 0 ? (
                <p className="px-1.5 py-2 text-2xs text-muted-foreground">
                  当前没有活跃任务。在对话里让 AI 帮你整理，任务会显示在对话里。
                </p>
              ) : (
                <ul className="mt-1 space-y-0.5">
                  {[...actionTasks, ...progressTasks].map((task) => (
                    <TaskContextRow key={task.id} task={task} />
                  ))}
                </ul>
              )}
              {board.truncated.active ? (
                <p className="px-1.5 pt-1 text-3xs text-muted-foreground/70">
                  仅显示前 {board.active.length} 条活跃任务，其余请到工作台查看。
                </p>
              ) : null}

              {recentTasks.length > 0 ? (
                <details className="group/recent mt-1">
                  <summary className="flex cursor-pointer list-none items-center justify-between rounded-lg px-1.5 py-1.5 text-2xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground">
                    <span>最近历史（{recentTasks.length}）</span>
                    <span className="text-3xs text-muted-foreground/70">
                      <span className="group-open/recent:hidden">展开</span>
                      <span className="hidden group-open/recent:inline">收起</span>
                    </span>
                  </summary>
                  <ul className="mt-0.5 space-y-0.5">
                    {recentTasks.map((task) => (
                      <TaskContextRow key={task.id} task={task} />
                    ))}
                  </ul>
                  {board.truncated.recent ? (
                    <p className="px-1.5 pb-1.5 text-3xs text-muted-foreground/70">
                      仅显示最近 {board.recent.length} 条，其余请到工作台查看。
                    </p>
                  ) : null}
                </details>
              ) : null}
            </>
          ) : null}
        </section>

        {/* 2. 当前对话产出：本对话沉淀的文档 */}
        <section aria-labelledby="chat-context-outputs">
          <div className="flex items-center justify-between gap-2 px-1.5">
            <h3
              id="chat-context-outputs"
              className="text-2xs font-medium text-muted-foreground"
            >
              当前对话产出
            </h3>
          </div>

          {!conversationId ? (
            <p className="px-1.5 py-2 text-2xs text-muted-foreground">
              发送消息并沉淀为文档后，本对话的产出会出现在这里。
            </p>
          ) : outputsQuery.isPending ? (
            <p className="flex items-center gap-2 px-1.5 py-2 text-2xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              加载中…
            </p>
          ) : outputsQuery.error ? (
            <p className="mx-1.5 mt-1.5 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-2 py-1.5 text-2xs text-destructive">
              {outputsQuery.error.message}
            </p>
          ) : outputs.length === 0 ? (
            <p className="px-1.5 py-2 text-2xs text-muted-foreground">
              本对话还没有沉淀文档。可在回答下方点「存为文档」。
            </p>
          ) : (
            <ul className="mt-1 space-y-0.5">
              {outputs.map((doc) => (
                <li key={doc.id}>
                  <Link
                    href={`/docs/${doc.id}`}
                    className="group flex items-start gap-2 rounded-lg px-1.5 py-2 transition-colors hover:bg-foreground/[0.04]"
                  >
                    {doc.inbox ? (
                      <Inbox className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    ) : (
                      <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-foreground">
                          {doc.title}
                        </span>
                        {doc.inbox ? (
                          <span className="shrink-0 rounded bg-warning/10 px-1 text-3xs text-warning">
                            草稿
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
                        <span className="shrink-0">{formatRelativeTime(doc.updatedAt)}</span>
                        {doc.excerpt ? (
                          <span className="truncate">{doc.excerpt}</span>
                        ) : null}
                      </span>
                    </span>
                    <ExternalLink
                      className="mt-0.5 size-3 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100"
                      aria-hidden
                    />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 3. 来源：用户消息里的图片 / 文件 / 链接 */}
        <section aria-labelledby="chat-context-sources">
          <div className="flex items-center justify-between gap-2 px-1.5">
            <h3
              id="chat-context-sources"
              className="text-2xs font-medium text-muted-foreground"
            >
              来源
            </h3>
            {sourceCount > 0 ? (
              <span className="shrink-0 text-3xs tabular-nums text-muted-foreground/70">
                {sourceCount}
              </span>
            ) : null}
          </div>

          {sourceCount === 0 ? (
            <p className="px-1.5 py-2 text-2xs text-muted-foreground">
              本对话还没有来源。引用文档、上传图片、添加文件或输入链接后会出现在这里。
            </p>
          ) : (
            <div className="mt-1.5 space-y-3">
              {docs.length > 0 ? (
                <div>
                  <p className="px-1.5 text-2xs text-muted-foreground/70">
                    文档 · {docs.length}
                  </p>
                  <ul className="mt-0.5 space-y-0.5">
                    {docs.map((doc) => (
                      <li key={doc.id}>
                        <Link
                          href={`/docs/${doc.docId}`}
                          title={`${doc.title || "未命名文档"} · ${DOC_REF_MODE_SHORT_LABELS[doc.mode]}`}
                          className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 text-xs transition-colors hover:bg-foreground/[0.04]"
                        >
                          {doc.mode === "full" ? (
                            <BookOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                          ) : (
                            <Quote className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                          )}
                          <span className="min-w-0 flex-1 truncate text-foreground">
                            {doc.title || "未命名文档"}
                          </span>
                          <span className="shrink-0 rounded-full bg-foreground/[0.05] px-1.5 py-0.5 text-3xs text-muted-foreground">
                            {DOC_REF_MODE_SHORT_LABELS[doc.mode]}
                          </span>
                          <ExternalLink
                            className="size-3 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100"
                            aria-hidden
                          />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {images.length > 0 ? (
                <div>
                  <p className="px-1.5 text-2xs text-muted-foreground/70">
                    图片 · {images.length}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-2 px-1.5">
                    {images.map((image) => (
                      <button
                        key={image.id}
                        type="button"
                        onClick={() => setPreviewImage(image)}
                        title={`查看图片 · ${formatRelativeTime(image.createdAt)}`}
                        className="size-11 overflow-hidden rounded-lg border border-foreground/10 bg-foreground/[0.04] transition hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <img
                          src={image.dataUrl}
                          alt="对话来源图片"
                          className="size-full object-cover"
                        />
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {links.length > 0 ? (
                <div>
                  <p className="px-1.5 text-2xs text-muted-foreground/70">
                    链接 · {links.length}
                  </p>
                  <ul className="mt-0.5 space-y-0.5">
                    {links.map((link) => (
                      <li key={link.id}>
                        <a
                          href={link.url}
                          target="_blank"
                          rel="noreferrer noopener"
                          title={link.url}
                          className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 text-xs transition-colors hover:bg-foreground/[0.04]"
                        >
                          <Link2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                          <span className="min-w-0 flex-1 truncate text-foreground">
                            {link.url.replace(/^https?:\/\//, "")}
                          </span>
                          <ExternalLink
                            className="size-3 shrink-0 text-muted-foreground opacity-0 transition group-hover:opacity-100"
                            aria-hidden
                          />
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {files.length > 0 ? (
                <div>
                  <p className="px-1.5 text-2xs text-muted-foreground/70">
                    文件 · {files.length}
                  </p>
                  <ul className="mt-0.5 space-y-0.5">
                    {files.map((file) => (
                      <li
                        key={file.id}
                        title={file.name}
                        className="flex items-center gap-2 rounded-lg px-1.5 py-1.5"
                      >
                        <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                          {file.name}
                        </span>
                        <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
                          {formatFileSize(file.size)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </section>
      </div>

      <Dialog
        open={previewImage !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewImage(null);
        }}
      >
        <DialogContent className="max-w-3xl p-2">
          <DialogTitle className="sr-only">图片预览</DialogTitle>
          {previewImage ? (
            <img
              src={previewImage.dataUrl}
              alt="对话来源图片预览"
              className="mx-auto max-h-[75vh] w-auto rounded-xl object-contain"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TaskContextRow({ task }: { task: TaskBoardCard }) {
  const status = taskStatusMeta(task.status);
  const result = describeTaskResult({
    kind: task.kind as TaskKind,
    status: task.status,
    taskId: task.id,
    pendingProposals: task.pendingProposals,
    deliverableDocId: task.deliverableDocId,
    partialReason: task.partialReason,
  });
  const noOutput = taskHasNoOutput({
    status: task.status,
    pendingProposals: task.pendingProposals,
    deliverableDocId: task.deliverableDocId,
  });
  const detail = task.status === "failed" && task.error ? task.error : (result?.text ?? task.goal);
  const inFlight = isInFlightTaskStatus(task.status);
  const pct =
    task.stepLimit > 0
      ? Math.min(100, Math.max(0, Math.round((task.steps / task.stepLimit) * 100)))
      : 0;
  const taskHref = `/tasks/${task.id}`;

  return (
    <li className="rounded-lg px-1.5 py-2 transition-colors hover:bg-foreground/[0.04]">
      <Link href={taskHref} className="block min-w-0">
        <span className="flex items-center gap-1.5">
          <span
            className={`size-1.5 shrink-0 rounded-full ${
              noOutput ? "bg-muted-foreground/40" : taskStatusDotClass(task.status)
            }`}
            aria-hidden
          />
          <span className="truncate text-xs font-medium text-foreground">
            {task.kindLabel}
          </span>
          <span className="shrink-0 text-3xs text-muted-foreground">{status.label}</span>
          {task.partialReason ? (
            <span className="shrink-0 rounded border border-warning/40 px-1 text-3xs text-warning">
              部分完成
            </span>
          ) : null}
          {task.pendingProposals > 0 ? (
            <span className="shrink-0 text-3xs text-warning">
              {task.pendingProposals} 待签收
            </span>
          ) : null}
          <span className="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground/70">
            {formatRelativeTime(task.createdAt)}
          </span>
        </span>
        <span
          className={`mt-0.5 block truncate text-2xs ${
            task.status === "failed" ? "text-destructive" : "text-muted-foreground"
          }`}
          title={detail}
        >
          {detail}
        </span>
        {inFlight ? (
          <span className="mt-1.5 flex items-center gap-2">
            <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-foreground/[0.07]">
              <span
                className="block h-full rounded-full bg-brand transition-[width] duration-300 motion-reduce:transition-none"
                style={{ width: `${pct}%` }}
              />
            </span>
            <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
              {task.steps}/{task.stepLimit} 步
            </span>
          </span>
        ) : null}
      </Link>
      {result && result.href !== taskHref ? (
        <Link
          href={result.href}
          className="mt-1 inline-flex text-2xs text-brand hover:underline"
        >
          {result.cta} →
        </Link>
      ) : null}
    </li>
  );
}
