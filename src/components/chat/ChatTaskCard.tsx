"use client";

import Link from "next/link";
import { ArrowRight, ListTodo } from "lucide-react";

import type { ChatTaskRef } from "@/lib/chat/types";

/**
 * 对话内任务卡（docs/对话与Agent边界收敛方案.md D1）。
 *
 * 派发成功后才出现：显示任务类型与目标，给「看进度 / 去签收」两个出口。
 * B1 只做真实 taskId 的入口；B2 起从 Message.meta 恢复，并接实时状态。
 * 卡片不是块——正文仍是模型说的话，它是挂在消息上的状态附属物。
 */
export function ChatTaskCard({ task }: { task: ChatTaskRef }) {
  const label = task.label || task.kind || "后台任务";
  return (
    <div className="mb-2 rounded-xl border border-brand/25 bg-brand/[0.04] px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-foreground">
        <ListTodo className="size-3.5 shrink-0 text-brand" aria-hidden />
        <span>已派发「{label}」</span>
        <Link
          href={`/tasks/${task.id}`}
          className="ml-auto inline-flex items-center gap-1 text-2xs font-medium text-brand underline-offset-2 hover:underline"
        >
          看进度 <ArrowRight className="size-3" aria-hidden />
        </Link>
      </div>
      {task.goal ? (
        <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted-foreground">
          {task.goal}
        </p>
      ) : null}
      <p className="mt-1 text-3xs text-muted-foreground/70">
        后台运行中；完成后产出待签收提案，不会直接改文档。
      </p>
    </div>
  );
}
