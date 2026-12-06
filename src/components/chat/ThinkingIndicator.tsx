"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import type { ChatStreamStatus } from "@/lib/chat/types";
import { WikiIngestDoneCard, WikiIngestRunningCard } from "./WikiIngestCard";

/**
 * "正在思考"等待态：从请求发出、到收到第一个字之间的那段空窗。
 *
 * 旗舰模型 / 带思考模式的模型首 token 常常要等十几秒，这段时间内消息气泡是空的。
 * 用户分不清是网络卡了、请求没发出去、还是模型在想，很容易以为发送失败。
 * 所以这里：
 *   1. 立刻给出 spinner + 文案，表明"请求已发出，正在等上游"；
 *   2. 超过 3 秒才显示秒数——短等待不需要制造焦虑，长等待才需要"它还活着"的证据。
 *
 * P2：`status` 是服务端状态帧（use-chat-stream 从 NDJSON 里解析），描述的是
 * 服务端此刻在干什么——检索文档注入这 1~3 秒不该伪装成"正在思考"：
 *   - context_search：正在检索你的文档（embedding + 检索进行中）
 *   - context_found docs>0：已结合 N 篇文档，上游生成中
 *   - context_found docs=0：没找到相关文档，凭已有知识回答
 *   - wiki_upsert（阶段三 E）：整理仪式感的执行期卡（真实阶段指示）
 * 状态帧没到 / 已被首个 delta 清掉时，回到默认"正在思考…"。
 */
export function ThinkingIndicator({
  status,
}: {
  status?: ChatStreamStatus | null;
}) {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  // wiki_upsert 执行期：整张整理卡接管（阶段三 E）。
  if (status?.stage === "wiki_upsert") {
    return <WikiIngestRunningCard title={status.title} sources={status.sources} />;
  }
  if (status?.stage === "wiki_upsert_done") {
    return (
      <WikiIngestDoneCard
        title={status.title}
        outcome={status.outcome}
        docId={status.docId}
        kept={status.kept}
        dropped={status.dropped}
      />
    );
  }

  const label = !status
    ? "正在思考…"
    : status.stage === "context_search"
      ? "正在检索你的文档…"
      : status.stage === "task_dispatched"
        ? "后台任务已派发，正在继续回答…"
        : status.docs > 0
          ? `已结合 ${status.docs} 篇文档，正在思考…`
          : "没找到相关文档，正在思考…";

  return (
    <span className="flex items-center gap-2 text-xs text-muted-foreground">
      <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
      {/* 只有静态文案进无障碍区域：秒数每秒变一次，念出来是骚扰。 */}
      <span role="status">{label}</span>
      {seconds >= 3 ? (
        <span
          className="font-mono text-3xs text-muted-foreground/70"
          aria-hidden
        >
          已等待 {seconds}s
        </span>
      ) : null}
    </span>
  );
}
