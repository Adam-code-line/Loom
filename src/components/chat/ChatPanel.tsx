"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Layers } from "lucide-react";

import { useChatStream } from "@/lib/hooks/use-chat-stream";
import { useConversationSync } from "@/lib/hooks/use-conversation-sync";
import { buildChatSystemPrompt } from "@/lib/chat/system-prompt";
import {
  ModelSwitcher,
  defaultModelOption,
} from "./ModelSwitcher";
import { UsageBadge } from "./UsageBadge";
import { MessageList } from "./MessageList";
import { InputBar } from "./InputBar";
import { EmptyState } from "./EmptyState";
import type { ChatMessage, ModelOption } from "@/lib/chat/types";

/**
 * 对话面板容器：组合顶部 navbar + 中部消息流 + 底部输入栏。
 *
 *   - 顶部：Logo + 会话名 + ModelSwitcher + UsageBadge + 「项目」入口
 *   - 中部：空态时显示 EmptyState 与示例 prompt，否则显示 MessageList
 *   - 底部：InputBar（输入 / 发送 / 停止 / 清空）
 *
 * 模型状态在 ChatPanel 层持有；变更后 useChatStream 的依赖更新，下次发送走新模型。
 */
export function ChatPanel({
  title,
  conversationId = null,
  initialMessages,
  initialModel,
  initialPrompt,
}: {
  title: string;
  /** 服务端已存在的会话 id；/c/new 时为 null，会在发出第一条消息时创建。 */
  conversationId?: string | null;
  /** 服务端恢复的历史消息。 */
  initialMessages?: ChatMessage[];
  /** 该会话上次使用的模型；决定刷新后下拉框显示什么。 */
  initialModel?: ModelOption | null;
  initialPrompt?: string;
}) {
  const [model, setModel] = useState<ModelOption>(
    () => initialModel ?? defaultModelOption(),
  );

  // 提示词里包含"当前注册了哪些区块"，必须等客户端 Registry 初始化完成后再取；
  // 同时它是整个会话的常量，用 useMemo 固定引用，避免每次渲染都重建 request body。
  const systemPrompt = useMemo(() => buildChatSystemPrompt(), []);

  const stream = useChatStream({
    providerId: model.providerId,
    model: model.modelId,
    systemPrompt,
    initialMessages,
  });

  // 把对话同步到服务端：首次发送时创建会话，每轮结束后落库（见 hook 内注释）。
  const sync = useConversationSync({
    conversationId,
    providerId: model.providerId,
    modelId: model.modelId,
    messages: stream.messages,
    isStreaming: stream.isStreaming,
  });

  // 首次进入页面如果带了 initialPrompt（例如从首页表单跳转过来的），
  // 自动把 prompt 作为首条用户消息发起请求。
  useEffect(() => {
    if (initialPrompt && !stream.isStreaming && stream.messages.length === 0) {
      stream.sendMessage(initialPrompt);
    }
    // 仅在挂载时跑一次：父组件传的 initialPrompt 是固定的初始值。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onPickPrompt = useCallback(
    (prompt: string) => {
      stream.sendMessage(prompt);
    },
    [stream],
  );

  // 清空要同时清本地与服务端：只清本地的话，刷新一次历史又回来了。
  const onReset = useCallback(() => {
    stream.reset();
    void sync.clear();
  }, [stream, sync]);

  // 标题优先用服务端生成的（首条消息落库时产生），否则用调用方给的名字。
  const headerTitle = sync.title ?? title;

  return (
    <div className="flex h-screen flex-col bg-transparent">
      {/* 顶部 navbar：Logo（品牌色）+ 会话名 + 模型切换器 + 用量徽标。
          底栏走"浅灰条"：与灰白页面底色自然分离，同时不抢对话内容的视觉权重。 */}
      <header className="bar-surface sticky top-0 z-30 shrink-0 border-b border-foreground/[0.08]">
        <div className="mx-auto flex h-14 w-full max-w-3xl items-center justify-between gap-3 px-4">
          <div className="flex items-center gap-2">
            <Link
              href="/"
              className="inline-flex size-7 items-center justify-center rounded-lg bg-brand text-brand-foreground"
              title="回到首页"
            >
              <Layers className="size-3.5" />
            </Link>
            <span className="truncate text-sm font-medium text-foreground">
              {headerTitle}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {/* 保存状态：只有落库的会话才需要提示，新建未落库时不显示，
                避免"已保存"出现在其实还没有任何记录的时刻。 */}
            {sync.conversationId ? (
              <span className="hidden text-[11px] text-muted-foreground sm:inline">
                {sync.saving ? "保存中…" : "已保存"}
              </span>
            ) : null}
            <ModelSwitcher value={model} onChange={setModel} />
            <UsageBadge usage={stream.totalUsage} />
          </div>
        </div>
      </header>

      {/* 中部对话流（可滚动） */}
      <main className="flex-1 overflow-y-auto px-4">
        {stream.messages.length === 0 ? (
          <EmptyState onPick={onPickPrompt} />
        ) : (
          <MessageList
            messages={stream.messages}
            isStreaming={stream.isStreaming}
          />
        )}
        {stream.error && (
          <div className="mx-auto mb-6 max-w-3xl rounded-xl border border-destructive/30 bg-destructive/[0.04] p-4 text-destructive">
            <p className="text-sm font-medium">生成出错</p>
            <p className="mt-1 text-xs text-destructive/80">{stream.error}</p>
          </div>
        )}
        {sync.error && (
          <div className="mx-auto mb-6 max-w-3xl rounded-xl border border-warning/40 bg-warning/[0.06] p-4 text-foreground">
            <p className="text-sm font-medium">对话未能保存</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {sync.error}（内容仍在页面上，可继续对话，稍后会自动重试保存）
            </p>
          </div>
        )}
      </main>

      {/* 底部输入栏（fixed 视觉，flex 自然占据底部） */}
      <InputBar
        isStreaming={stream.isStreaming}
        onSend={stream.sendMessage}
        onStop={stream.stop}
        onReset={onReset}
      />
    </div>
  );
}