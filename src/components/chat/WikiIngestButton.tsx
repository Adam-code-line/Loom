"use client";

import { BookMarked, Loader2 } from "lucide-react";
import { useState } from "react";

/**
 * 「整理为主题页」入口（智库实施方案 任务 1.2b，拍板⑤：自然语言 + 按钮）。
 *
 * 出现时机：这条回答的块里**有 source 块**——即 AI 真的引用了用户的文档
 * （引用来源是检索注入的可见证据，没有引用就没有"值得整理"的素材）。
 * 点击 = 用 sendFollowUp 直接发送一条预设指令，让模型走 wiki_upsert 通路；
 * 整理产物进 Inbox 草稿等人转正（防幻觉沉淀），按钮本身不做任何写库。
 *
 * 预览 / 分享页没有 sendFollowUp，调用方判断后不渲染（自然降级）。
 */
export function WikiIngestButton({
  onSend,
  disabled,
}: {
  /** 预设指令的发送通路（对话流传 ctx.sendFollowUp；文档/分享页不传则不渲染）。 */
  onSend: (prompt: string) => void;
  /** 生成中禁点（会打断正在进行的回答）。 */
  disabled?: boolean;
}) {
  const [sent, setSent] = useState(false);

  if (sent) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground">
        <BookMarked className="size-3 text-brand" />
        整理中，看下一条回复
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setSent(true);
          onSend(
            "把这条回答引用的文档内容整理成一篇主题页：用 wiki_upsert 归档，" +
              "标题取一个稳定的主题名，内容说人话、结论先行，可用表格/图表块，" +
              "不确定的标「待确认」，sourceDocIds 从回答的引用来源里抄。",
          );
        }}
        title="让 AI 把这条回答引用的文档要点整理成主题页（先进收件箱草稿，你在文档区确认后转正）"
        className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
      >
        {disabled ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <BookMarked className="size-3" />
        )}
        整理为主题页
      </button>
    </span>
  );
}
