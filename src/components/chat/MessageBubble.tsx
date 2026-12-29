"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BookOpen, MessageSquareText, Pencil, Quote, X } from "lucide-react";
import { parseBlocks } from "@/lib/chat/blocks-parser";
import { DOC_REF_MODE_LABELS } from "@/lib/chat/doc-refs";
import { editableProps } from "@/lib/chat/block-patch";
import type { PatchBlockFn } from "@/lib/chat/block-patch";
import { messageImageKey, messageImageSrc } from "@/lib/media/message-image";
import { useMascotStore } from "@/lib/mascot/store";
import { useBlockContext } from "@/components/render/block-context";
import { BlockEditPanel } from "@/components/render/BlockEditPanel";
import { ThinkingIndicator } from "./ThinkingIndicator";
import { MessageCopyButton, MessageToDocButton } from "./BlockActions";
import { WikiIngestButton } from "./WikiIngestButton";
import { WikiIngestCardFromStatus } from "./WikiIngestCard";
import { WikiInjectBanner, collectSourceBlocks } from "./WikiInjectBanner";
import { ChatTaskCard } from "./ChatTaskCard";
import { AskPanel } from "./AskPanel";
import { ChatBlock, MessageBlockContext } from "./ChatBlock";
import type { ChatMessage, ChatStreamStatus } from "@/lib/chat/types";

/**
 * 单条消息气泡。
 *
 *   - user：右对齐、灰底圆角；不渲染 markdown，原文保留换行。
 *   - assistant：左对齐、无气泡边框，正文直接落在卡片底色上（参考 Qoder，避免与主面板套娃割裂）；
 *       - 解析 message.content 为 blocks。
 *       - 若只有 1 个 markdown 块（典型场景：常规对话文本），走 Markdown 渲染以保留
 *         react-markdown + remark-gfm 的完整语法覆盖。
 *       - 否则（出现 chart / canvas / component 等围栏块任一）走 BlockScheduler。
 *   - 流式生成期间显示"打字光标"（一条细线）。
 *   - 中止时给一个淡"已停止"标记（依然用次要色，不上主题色）。
 *   - 主题克制：标题、徽标默认中性灰黑，仅"主品牌色"留给 Logo / 主 CTA。
 *
 * 包 memo 的意义：流式期间每个 delta 都会让 MessageList 重渲染，
 * 而历史消息的对象引用并未改变（use-chat-stream 用 `prev.map(m => 命中才替换)`），
 * 所以 memo 能让几十条历史气泡全部跳过——只有正在流式输出的那条会重渲染。
 */
export const MessageBubble = memo(function MessageBubble({
  message,
  userQuestion,
  onPatchBlock,
  streamStatus,
}: {
  message: ChatMessage;
  /** 这条回答对应的用户输入（紧邻的前一条 user 消息原文），整段追问的引用用。 */
  userQuestion?: string;
  /** 就地编辑一个块：由 ChatPanel 实现（写回消息原文）。 */
  onPatchBlock?: PatchBlockFn;
  /**
   * 服务端状态帧（P2 上下文注入）。只有流式中的那条消息会带：
   * MessageList 只在 `m.done === false` 时传，历史消息恒 undefined，
   * memo 对它们的豁免不受影响。
   */
  streamStatus?: ChatStreamStatus | null;
}) {
  if (message.role === "user") {
    const images = message.images ?? [];
    const docRefs = message.docRefs ?? [];
    return (
      // group/msg：复制钮悬浮气泡区域才浮现（含气泡与复制钮本体）。
      // 去掉头像后，气泡右缘贴齐内容列右缘，与 AI 气泡左缘对称。
      <div className="group/msg flex justify-end" data-chat-turn={message.id}>
        <div className="relative max-w-[85%]">
          <div className="max-w-full rounded-2xl rounded-br-md border border-foreground/[0.06] bg-secondary px-4 py-2.5 text-sm leading-relaxed text-foreground shadow-panel">
            {/* 随消息引用的文档：可点击跳到对应文档页；刷新后由 Message.meta 恢复。 */}
            {docRefs.length > 0 && (
              <div className="mb-1.5 flex flex-wrap justify-end gap-1.5">
                {docRefs.map((ref) => (
                  <Link
                    key={ref.id}
                    href={`/docs/${ref.id}`}
                    title={`${ref.title || "未命名文档"} · ${DOC_REF_MODE_LABELS[ref.mode]} · 打开文档`}
                    className="inline-flex max-w-[240px] items-center gap-1 rounded-lg border border-foreground/10 bg-card/70 px-2 py-1 text-2xs text-foreground transition hover:border-primary/40"
                  >
                    {ref.mode === "full" ? (
                      <BookOpen className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                    ) : (
                      <Quote className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                    )}
                    <span className="min-w-0 truncate">{ref.title || "未命名文档"}</span>
                    <span className="shrink-0 text-3xs text-muted-foreground">
                      {DOC_REF_MODE_LABELS[ref.mode]}
                    </span>
                  </Link>
                ))}
              </div>
            )}
            {/* 随消息附带的图片（画板「发给 AI」/ 贴图）：缩略网格在文字上方，
                点击放大到原图（浏览器默认行为即可，P0 不做灯箱）。 */}
            {images.length > 0 && (
              <div className="mb-1.5 flex flex-wrap justify-end gap-1.5">
                {images.map((img, i) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <a
                    key={messageImageKey(img, i)}
                    href={messageImageSrc(img)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <img
                      src={messageImageSrc(img)}
                      alt={`附件图片 ${i + 1}`}
                      className="max-h-32 max-w-[12rem] rounded-lg border border-foreground/10 object-cover"
                    />
                  </a>
                ))}
              </div>
            )}
            {message.content && <p className="whitespace-pre-wrap">{message.content}</p>}
          </div>
          {/* 复制钮绝对定位在气泡左侧：不占流内空间，也不挤偏气泡右缘。 */}
          <div className="absolute right-full top-0.5 mr-1.5">
            <MessageCopyButton text={message.content} compact />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="group/msg flex justify-start">
      {/* 宽度撑满内容列：AI 气泡左缘贴齐内容列左缘、右缘贴齐右缘，
          与右对齐的用户气泡共用同一条右边界（不再被 85% 上限收窄）。
          侧板并排布局：编辑/追问面板打开时（后代 `.block-aside`，见 ChatBlock
          与下方动作行），气泡整体左移「半个列宽 + 半个间距」，与右侧同宽面板
          视觉对称。左移量必须与面板几何配套（放不下时面板退回覆盖式、块也就不挂
          `.block-aside`，见 lib/chat/aside-layout.ts）——固定百分比配视口断点
          会让正文左半截被 `overflow-x: clip` 裁掉。 */}
      <div className="w-full transition-transform duration-300 ease-out motion-reduce:transition-none has-[.block-aside]:translate-x-[calc(-50%_-_0.75rem)]">
        <AssistantBody
          message={message}
          userQuestion={userQuestion}
          onPatchBlock={onPatchBlock}
          streamStatus={streamStatus}
        />
        {(message.usage || message.aborted) && (
          <div className="mt-1.5 flex items-center gap-2 px-1 text-xs text-muted-foreground">
            {message.aborted && <span>已停止</span>}
            {message.usage && (
              <span className="font-mono">
                in {message.usage.inputTokens.toLocaleString()} · out{" "}
                {message.usage.outputTokens.toLocaleString()}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

/**
 * 助手消息主体：根据 blocks 形态选择 Markdown 直渲或 BlockScheduler。
 */
function AssistantBody({
  message,
  userQuestion,
  onPatchBlock,
  streamStatus,
}: {
  message: ChatMessage;
  /** 这条回答对应的用户输入，整段追问的引用说明用。 */
  userQuestion?: string;
  onPatchBlock?: PatchBlockFn;
  /** 服务端状态帧：等待态被 ThinkingIndicator 消费；整理完成帧在此渲染完成卡。 */
  streamStatus?: ChatStreamStatus | null;
}) {
  const ctx = useBlockContext();
  const [asking, setAsking] = useState(false);
  const [editing, setEditing] = useState(false);
  const canAsk = Boolean(ctx.sendFollowUp) && ctx.canAsk;
  // 并排布局只在实测放得下时启用（同 ChatBlock，见 lib/chat/aside-layout.ts）。
  const aside = Boolean(ctx.asideRoom);
  // 整段追问**不贴全文**：上一轮问答本来就在对话历史里（每次发送都带上），
  // 再贴一遍只是浪费 token。引用的语义由一句引导语承担，问题在面板里补。
  const askQuote = userQuestion
    ? `上一轮我问了「${userQuestion.length > 80 ? userQuestion.slice(0, 80) + "…" : userQuestion}」，就你这条回答继续讨论：`
    : "就你上一条回答继续讨论：";
  // pending 只在流式期间开：没写完的围栏标记成"生成中"占位，避免裸代码刷屏。
  // 一旦 done（本轮结束或历史消息），解析器回到原语义——
  // 那时若围栏仍未闭合，说明模型输出有问题，宁可把原文显示出来让人排查，
  // 也不要用一个永远转圈的骨架屏把内容吞掉。
  const streaming = message.done === false;
  // 带上 messageId 让块缓存按消息分桶：否则本条消息的块会和别的消息
  // 在"相同偏移"上互相覆盖，就地编辑后重解析时白白丢掉命中率。
  const blocks = useMemo(
    () => parseBlocks(message.content, { pending: streaming, messageId: message.id }),
    [message.content, streaming, message.id],
  );

  // 注入命中横幅（阶段三 F）：消息里的 source 块收进横幅（默认一行摘要、
  // 点开是原 SourceBlock 列表），主列表不再重复渲染它们。历史消息同样生效。
  const sourceBlocks = useMemo(() => collectSourceBlocks(blocks), [blocks]);
  const bodyBlocks = useMemo(
    () => (sourceBlocks.length > 0 ? blocks.filter((b) => b.kind !== "source") : blocks),
    [blocks, sourceBlocks.length],
  );

  // 块感知脉冲（P2，方案 §3.1）：流式期间每**定型**一个块（围栏闭合 / 新的
  // 文本段落分节），鲁姆就抖一针；图表/画布/3D 歪头看一眼，表格左右数数。
  // 只数非 pending 的块——骨架屏"还在长"，不算定型。历史消息渲染不发脉冲。
  const settledBlocks = useMemo(
    () => blocks.filter((b) => b.kind !== "pending"),
    [blocks],
  );
  const settledCountRef = useRef(0);
  useEffect(() => {
    const prev = settledCountRef.current;
    settledCountRef.current = settledBlocks.length;
    if (!streaming || settledBlocks.length <= prev) return;
    const kind = settledBlocks[settledBlocks.length - 1]?.kind ?? "markdown";
    useMascotStore.getState().blockSettled(kind);
  }, [settledBlocks, streaming]);

  // 简化路径：只剩 1 个 markdown 块时，沿用 Markdown 组件以享受 react-markdown + remark-gfm 的语法覆盖。
  const singleMarkdown =
    bodyBlocks.length === 1 && bodyBlocks[0].kind === "markdown";
  // 纯文字回答：块级悬浮条与底部动作行功能重复且会盖住正文，
  // 所以块级操作条让位，编辑入口并入底部动作行。
  const singleBlock = singleMarkdown ? bodyBlocks[0] : null;
  const canEditSingle =
    Boolean(onPatchBlock) && singleBlock !== null && editableProps(singleBlock) !== null;

  // 这条回答引用了用户文档（有 source 块）→ 有"值得整理"的素材，才给
  // 「整理为主题页」入口（智库 P1 任务 1.2b）。预览/分享页没有 sendFollowUp，自然降级。
  const citedDocs = blocks.some((b) => b.kind === "source");
  const canWiki = Boolean(ctx.sendFollowUp) && citedDocs;

  // 还没收到第一个字。此时 content 为空 → parseBlocks 返回 [] →
  // singleMarkdown 不成立、也没有任何块可渲染，气泡会是一张空卡片。
  // 首 token 可能要等十几秒（旗舰 / 思考模型），必须单独给等待反馈，
  // 否则用户以为请求没发出去。
  const waiting = !message.done && !message.content;
  // 整理完成帧（阶段三 E）：活到本轮流式结束（use-chat-stream 不清它），
  // "✓ 已放入收件箱"在正文上方停留——刷新后消失，历史回看靠模型转述与 /docs。
  const wikiDone =
    !waiting && streamStatus?.stage === "wiki_upsert_done" ? streamStatus : null;

  return (
    <div className="px-0.5 py-1 text-sm text-foreground">
      {/* 块要能"改自己"，就得知道自己在哪条消息里——由这一层把 messageId 绑进上下文。
          用户消息没有块，不用包。 */}
      <MessageBlockContext
        messageId={message.id}
        onPatchBlock={onPatchBlock}
        streaming={streaming}
      >
        {waiting ? (
          <>
            {message.task ? <ChatTaskCard task={message.task} /> : null}
            <ThinkingIndicator status={streamStatus} />
          </>
        ) : (
          <>
            {message.task ? <ChatTaskCard task={message.task} /> : null}
            {wikiDone ? <WikiIngestCardFromStatus status={wikiDone} /> : null}
            <WikiInjectBanner sources={sourceBlocks} />
            <div className={singleMarkdown ? "" : "space-y-2"}>
              {bodyBlocks.map((b) => (
                // ChatBlock 一个块一层 group/block：悬停只亮"这一块"的操作条，
                // 不会整条消息一起亮起来。纯文字回答不挂块级操作条（与底部
                // 动作行重复且遮挡正文），其余多块回答仍逐块给入口。
                <ChatBlock key={b.id} block={b} showActions={!singleMarkdown} />
              ))}
            </div>
            {!message.done && (
              <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse bg-foreground/40 align-middle" />
            )}
            {/* 动作行：复制原文 / 追问（整段）/ 存成文档。
                只有回答定型后才给——流式途中存下来的是半句话。
                整行悬浮浮现（group/msg）：动作是低频的，常驻会一直抢视觉；
                追问 / 编辑面板打开时强制常亮且（放得下时）挂 `.block-aside`
                标记类：气泡左移，面板锚在动作行右下并排。 */}
            {message.done ? (
              <div
                className={`relative mt-2 flex flex-wrap items-center gap-2 transition-opacity focus-within:opacity-100 group-hover/msg:opacity-100 ${
                  asking || editing
                    ? `opacity-100${aside ? " block-aside" : ""}`
                    : "opacity-0"
                }`}
              >
                <MessageCopyButton text={message.content} />
                {canEditSingle ? (
                  <button
                    type="button"
                    onClick={() => {
                      setAsking(false);
                      setEditing((v) => !v);
                    }}
                    title={
                      editing
                        ? "收起编辑面板"
                        : "就地改这条回答的内容（改完写回消息，下一轮 AI 也能看到）"
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-xs font-medium text-foreground shadow-panel transition hover:border-foreground/25"
                  >
                    {editing ? <X className="size-3" /> : <Pencil className="size-3" />}
                    {editing ? "收起" : "编辑"}
                  </button>
                ) : null}
                {canAsk ? (
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(false);
                      setAsking((v) => !v);
                    }}
                    title={
                      asking
                        ? "收起追问面板"
                        : "就这条回答向 AI 追问（上下文已在对话里，不用复制粘贴）"
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-xs font-medium text-foreground shadow-panel transition hover:border-foreground/25"
                  >
                    <MessageSquareText className="size-3" />
                    {asking ? "收起" : "追问"}
                  </button>
                ) : null}
                <MessageToDocButton messageId={message.id} />
                {canWiki ? (
                  <WikiIngestButton
                    disabled={!ctx.canAsk}
                    onSend={(prompt) => ctx.sendFollowUp?.(prompt)}
                  />
                ) : null}
                {editing && singleBlock ? (
                  <div
                    className={`panel-pop absolute z-30 overflow-y-auto overscroll-contain rounded-xl border border-foreground/12 bg-card shadow-panel-lg ${
                      aside
                        ? "left-full right-auto top-0 ml-6 w-full"
                        : "right-0 top-8 w-[min(22rem,calc(100vw-2.5rem))]"
                    }`}
                  >
                    <BlockEditPanel
                      variant="popover"
                      block={singleBlock}
                      onClose={() => setEditing(false)}
                      onSave={(props) => onPatchBlock?.(message.id, singleBlock.id, props)}
                    />
                  </div>
                ) : null}
                {asking ? (
                  <div
                    className={`panel-pop absolute z-30 overflow-y-auto overscroll-contain rounded-xl border border-foreground/12 bg-card shadow-panel-lg ${
                      aside
                        ? "left-full right-auto top-0 ml-6 w-full"
                        : "right-0 top-8 w-[min(22rem,calc(100vw-2.5rem))]"
                    }`}
                  >
                    <AskPanel
                      quote={askQuote}
                      quoteLabel="上一轮回答"
                      busy={!ctx.canAsk}
                      onSend={(prompt) => ctx.sendFollowUp?.(prompt)}
                      onClose={() => setAsking(false)}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </MessageBlockContext>
    </div>
  );
}
