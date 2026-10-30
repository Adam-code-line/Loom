"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { PanelLeft, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useQuery } from "@tanstack/react-query";

import { LogoMark } from "@/components/brand/Logo";
import {
  conversationKey,
  fetchConversation,
} from "@/lib/queries/conversation";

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
import { ChatSidebar } from "./ChatSidebar";
import {
  BlockContextProvider,
  type BlockContextValue,
} from "@/components/render/block-context";
import { parseBlocks } from "@/lib/chat/blocks-parser";
import { patchBlockContent } from "@/lib/chat/block-patch";
import type { PatchBlockFn } from "@/lib/chat/block-patch";
import type { ChatMessage, ModelOption } from "@/lib/chat/types";

/** 桌面端侧边栏展开状态的本地存储键。 */
const SIDEBAR_STORAGE_KEY = "loom:chat-sidebar-open";

/**
 * 对话面板容器：组合顶部 navbar + 左侧历史侧边栏 + 中部消息流 + 底部输入栏。
 *
 *   - 顶部：侧边栏开关 + Logo + 会话名 + ModelSwitcher + UsageBadge
 *   - 左侧：ChatSidebar（历史对话 / 导航入口），桌面可折叠、窄屏走抽屉
 *   - 中部：空态时显示 EmptyState 与示例 prompt，否则显示 MessageList
 *   - 底部：InputBar（输入 / 发送 / 停止 / 清空）
 *
 * 模型状态在 ChatPanel 层持有；变更后 useChatStream 的依赖更新，下次发送走新模型。
 */
function ChatPanelInner({
  title,
  conversationId = null,
  initialMessages,
  initialModel,
  initialPrompt,
}: {
  title: string;
  /** 服务端已存在的会话 id；/c/new 时为 null，会在发出第一条消息时创建。 */
  conversationId?: string | null;
  /** 历史消息。由外壳从 Query 缓存取来（首屏那份来自 SSR 预取 + hydrate）。 */
  initialMessages?: ChatMessage[];
  /** 该会话上次使用的模型；决定刷新后下拉框显示什么。 */
  initialModel?: ModelOption | null;
  initialPrompt?: string;
}) {
  const [model, setModel] = useState<ModelOption>(
    () => initialModel ?? defaultModelOption(),
  );

  // 侧边栏展开状态：默认展开，之后跟随用户上一次的选择（只在挂载后读，
  // 避免服务端渲染与客户端首帧不一致）。
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  useEffect(() => {
    const stored = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (stored !== null) setSidebarOpen(stored === "1");
  }, []);

  useEffect(() => {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarOpen ? "1" : "0");
  }, [sidebarOpen]);

  const closeMobileSidebar = useCallback(() => setMobileSidebarOpen(false), []);

  // 提示词里包含"当前注册了哪些区块"，必须等客户端 Registry 初始化完成后再取。
  // 做成函数而不是常量：系统提示词里的区块清单按**本轮输入**裁剪（任务 5a），
  // 第一轮问文案、第五轮问落地页，需要的清单不一样。
  // useCallback 固定引用，避免每次渲染都让 useChatStream 的 sendMessage 重建。
  const buildPrompt = useCallback(
    (userText: string) => buildChatSystemPrompt(userText),
    [],
  );

  const stream = useChatStream({
    providerId: model.providerId,
    model: model.modelId,
    systemPrompt: buildPrompt,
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

  // 侧边栏列表的刷新时机：本轮保存"刚刚结束"的那一刻（saving 的下降沿）。
  // 保存进行中就拉列表只会拉到旧数据，所以不能用 saving 本身做依赖。
  const [historyKey, setHistoryKey] = useState(0);
  const wasSaving = useRef(false);
  useEffect(() => {
    if (wasSaving.current && !sync.saving) setHistoryKey((k) => k + 1);
    wasSaving.current = sync.saving;
  }, [sync.saving]);

  // 当前打开的会话：优先用服务端已落库的 id（/c/new 在首条消息保存后才会拿到）。
  const activeConversationId = sync.conversationId ?? conversationId;

  // 标题优先用服务端生成的（首条消息落库时产生），否则用调用方给的名字。
  const headerTitle = sync.title ?? title;

  // 块的交互上下文：对话里的块（图表等）拿到它之后，就能"以用户身份"发起追问。
  // sendMessage 在生成中本就会自己拒绝，这里再给 canAsk 是为了让渲染器
  // 提前收起可点样式，避免出现"看着能点、点了没反应"。
  const { sendMessage, isStreaming } = stream;
  const blockCtx = useMemo<BlockContextValue>(
    () => ({
      ask: (prompt: string) => void sendMessage(prompt),
      canAsk: !isStreaming,
      patch: () => {},
      canPatch: false,
    }),
    [sendMessage, isStreaming],
  );

  /**
   * 就地编辑一个块：取出它的消息原文 → 按偏移替换那一段 → 写回消息。
   *
   * patch 必须由"知道自己在哪条消息里"的那一层来绑定（MessageBubble 会用
   * 自己的 messageId 再包一层 Provider），放在这里只能拿到 messageId 参数。
   *
   * messages 走 ref 读取而不是进依赖数组：stream.messages 每来一个 delta
   * 就是一个新数组，若进依赖，patchBlock 每次渲染都是新引用，
   * 而它正是传给 MessageBubble 的 onPatchBlock —— 那会让所有历史气泡的
   * memo 全部失效，每个 delta 都要把几十条历史消息重新渲染一遍。
   * （注释里原本只防了"依赖整个 stream 对象"，没防住 messages 本身。）
   */
  const messagesRef = useRef(stream.messages);
  messagesRef.current = stream.messages;

  const patchBlock = useCallback(
    (messageId: string, blockId: string, props: Record<string, unknown>) => {
      const target = messagesRef.current.find((m) => m.id === messageId);
      if (!target) return;
      const block = parseBlocks(target.content, { messageId }).find(
        (b) => b.id === blockId,
      );
      if (!block) return;
      const next = patchBlockContent(target.content, block, props);
      // 没变就不写：否则会产生一次无意义的重渲染与保存。
      if (next === target.content) return;
      stream.editMessageContent(messageId, next);
    },
    // 只依赖稳定的 setter：messages 已从 ref 读，引用因此可以跨帧不变。
    [stream.editMessageContent],
  );

  return (
    <div className="flex h-screen flex-col bg-transparent">
      {/* 顶部 navbar：Logo（品牌色）+ 会话名 + 模型切换器 + 用量徽标。
          底栏走"浅灰条"：与灰白页面底色自然分离，同时不抢对话内容的视觉权重。 */}
      <header className="bar-surface sticky top-0 z-30 shrink-0 border-b border-foreground/[0.08]">
        <div className="flex h-14 w-full items-center gap-2 px-3">
          {/* 侧边栏开关：桌面折叠/展开，窄屏弹出抽屉。
              两个按钮互斥地出现，避免同一位置出现两种语义。 */}
          <button
            type="button"
            onClick={() => setSidebarOpen((prev) => !prev)}
            title={sidebarOpen ? "收起侧边栏" : "展开侧边栏"}
            className="hidden rounded-lg p-1.5 text-muted-foreground transition hover:bg-card hover:text-foreground lg:inline-flex"
          >
            {sidebarOpen ? (
              <PanelLeftClose className="size-4" />
            ) : (
              <PanelLeftOpen className="size-4" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            title="打开侧边栏"
            className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-card hover:text-foreground lg:hidden"
          >
            <PanelLeft className="size-4" />
          </button>

          <div className="flex min-w-0 items-center gap-2">
            <Link
              href="/"
              className="inline-flex shrink-0 items-center justify-center"
              title="回到首页"
            >
              <LogoMark size={24} />
            </Link>
            <span className="truncate text-sm font-medium text-foreground">
              {headerTitle}
            </span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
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

      {/* 主体：左侧历史侧边栏 + 右侧对话区。
          用 min-h-0 让子级能真正滚动——否则 flex 子项会按内容撑高，
          消息流溢出到页面外而不是在自己的容器里滚。 */}
      <div className="flex min-h-0 flex-1">
        <ChatSidebar
          open={sidebarOpen}
          mobileOpen={mobileSidebarOpen}
          activeId={activeConversationId}
          reloadKey={historyKey}
          onCloseMobile={closeMobileSidebar}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          {/* 中部对话流（可滚动） */}
          <main className="flex-1 overflow-y-auto px-4">
            {stream.messages.length === 0 ? (
              <EmptyState onPick={onPickPrompt} />
            ) : (
              <BlockContextProvider value={blockCtx}>
                <MessageList
                  messages={stream.messages}
                  isStreaming={stream.isStreaming}
                  onPatchBlock={patchBlock}
                />
              </BlockContextProvider>
            )}
            {stream.error && (
              <div className="mx-auto mb-6 max-w-3xl rounded-xl border border-destructive/30 bg-destructive/[0.04] p-4 text-destructive">
                <p className="text-sm font-medium">生成出错</p>
                <p className="mt-1 text-xs text-destructive/80">
                  {stream.error}
                </p>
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
      </div>
    </div>
  );
}

/**
 * 对话面板外壳：只负责取数，**数据就绪后才挂载内层**。
 *
 * 为什么要拆两层 —— `useChatStream` 里的消息状态是
 * `useState(() => initialMessages ?? [])`，**只在挂载那一刻读一次**。
 * 如果让内层先挂载、等 query 数据回来再补，那些数据根本进不到 stream 的
 * 初始状态里，用户会看到一段空白对话。所以内层必须等到数据就绪。
 *
 * 三条路径分别落在哪：
 *   - 首屏（刷新 / 分享进入）：SSR 预取已 hydrate 进缓存 → 同步命中 → 立刻挂载
 *   - 切换对话：命中内存缓存 → 同步命中 → 立刻挂载；没命中 → 短暂 loading
 *   - /c/new：conversationId 为 null，不查询 → 立刻挂载，消息为空
 *
 * 顺带修掉一个隐患：以前 `initialPrompt` 的自动发送跑在挂载时，而那时
 * 消息可能还没到；现在内层挂载时数据必然就绪，不会误判成"空对话"。
 */
export function ChatPanel(props: {
  title: string;
  conversationId?: string | null;
  initialModel?: ModelOption | null;
  initialPrompt?: string;
}) {
  const conversationId = props.conversationId ?? null;

  const { data, isPending, error } = useQuery({
    queryKey: conversationKey(conversationId ?? ""),
    queryFn: ({ signal }) => fetchConversation(conversationId ?? "", signal),
    // /c/new 还没有 id，不用查。
    enabled: Boolean(conversationId),
  });

  if (conversationId && isPending) {
    return (
      <div className="flex h-screen items-center justify-center text-sm text-muted-foreground">
        正在载入对话…
      </div>
    );
  }

  // 客户端重新取数时会话可能已被删除（首屏由服务端 notFound() 拦掉了，
  // 走不到这里）。这种情况给一个能看懂的出口，而不是空白对话。
  if (conversationId && error) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-sm font-medium text-foreground">
          这个对话没能载入
        </p>
        <p className="text-xs text-muted-foreground">{error.message}</p>
        <Link
          href="/projects"
          className="mt-2 text-xs text-primary underline-offset-2 hover:underline"
        >
          回到项目列表
        </Link>
      </div>
    );
  }

  return <ChatPanelInner {...props} initialMessages={data?.messages ?? []} />;
}