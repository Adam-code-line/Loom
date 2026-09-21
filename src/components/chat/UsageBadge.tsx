"use client";

import { Activity } from "lucide-react";
import type { ChatUsage } from "@/lib/chat/types";

/**
 * 顶部用量徽标。把"当前对话累计 input / output token"展示出来；
 * 主题色仅用于"小圆点"指示激活，其它文字一律中性灰。
 */
export function UsageBadge({ usage }: { usage: ChatUsage }) {
  const total = usage.inputTokens + usage.outputTokens;
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-foreground/12 bg-card px-3 py-1 text-xs text-muted-foreground shadow-panel">
      <Activity className="size-3.5 text-foreground" />
      <span className="text-foreground">In</span>
      <span className="font-mono">{usage.inputTokens.toLocaleString()}</span>
      <span className="text-foreground/40">·</span>
      <span className="text-foreground">Out</span>
      <span className="font-mono">{usage.outputTokens.toLocaleString()}</span>
      <span className="text-foreground/40">·</span>
      <span className="text-foreground">Tokens</span>
      <span className="font-mono">{total.toLocaleString()}</span>
    </span>
  );
}