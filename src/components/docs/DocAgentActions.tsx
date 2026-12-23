import Link from "next/link";
import { Link2, Sparkles, Stethoscope } from "lucide-react";

import { taskChatHref } from "@/lib/agent/chat-prompts";

/**
 * 文档页内联 Agent 入口（优化建议 §4.2 B3；P1 派发入口收敛）。
 *
 * 把整理动作下沉到"上下文发生处"：读这篇文档时，带着这篇文档的指令去对话，
 * 由对话模型调用 dispatch_task（scope.docIds 收窄到本篇）；产出仍是待签收提案
 * ——不绕过提案制，也不在页面里保留第二套派发 API。
 */

interface Action {
  key: string;
  label: string;
  icon: typeof Stethoscope;
  prompt: string;
}

export function DocAgentActions({ docId, docTitle }: { docId: string; docTitle: string }) {
  const title = docTitle.trim() || docId;
  const actions: Action[] = [
    {
      key: "lint",
      label: "后台体检",
      icon: Stethoscope,
      prompt: `帮我给文档《${title}》（docId: ${docId}）做一次后台体检。`,
    },
    {
      key: "links",
      label: "后台补链",
      icon: Link2,
      prompt: `帮我给文档《${title}》（docId: ${docId}）找 2–5 个真正相关的文档，用双链建议在文末「## 相关主题」补 [[双链]]；不要改动正文其他部分，相关度不够就不提。`,
    },
    {
      key: "summary",
      label: "后台摘要",
      icon: Sparkles,
      prompt: `帮我给文档《${title}》（docId: ${docId}）写一段 3–5 句的摘要，作为文首的引用块并入（保留原文不动），标题不变。`,
    },
  ];

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <span className="text-3xs uppercase tracking-wider text-muted-foreground/70">
        后台 Agent
      </span>
      {actions.map((action) => {
        const Icon = action.icon;
        return (
          <Link
            key={action.key}
            href={taskChatHref(action.prompt)}
            title="去对话里派发到后台执行，产出以提案形式待签收"
            className="inline-flex items-center gap-1 rounded-lg border border-foreground/12 bg-card px-2 py-1 text-2xs text-muted-foreground shadow-panel transition hover:border-brand/40 hover:text-brand"
          >
            <Icon className="size-3" />
            {action.label}
          </Link>
        );
      })}
      <span className="text-3xs text-muted-foreground/70">在对话里派发，完成后签收提案</span>
    </div>
  );
}
