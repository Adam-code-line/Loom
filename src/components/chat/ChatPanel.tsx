"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { PanelLeft, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { RailMenuButton } from "@/components/layout/RailMenuButton";
import { useShellTopInset } from "@/components/layout/shell-inset-context";
import {
  conversationKey,
  fetchConversation,
} from "@/lib/queries/conversation";

import type { ImageAttachRef } from "@/lib/chat/input-inject";
import { useChatStream } from "@/lib/hooks/use-chat-stream";
import { useConversationSync } from "@/lib/hooks/use-conversation-sync";
import { useMascotChatBinding } from "@/lib/mascot/bind";
import { buildChatSystemPrompt } from "@/lib/chat/system-prompt";
import { blockPrefsPromptSection } from "@/lib/preferences/block-defaults";
import { usePrefsStore } from "@/lib/preferences/store";
import { AUTO_MODEL, resolveChatModel } from "@/lib/chat/model-option";
import { MessageList } from "./MessageList";
import { ChatTurnRail, type ChatTurn } from "./ChatTurnRail";
import { InputBar } from "./InputBar";
import { EmptyState } from "./EmptyState";
import { ChatSidebarDock } from "./ChatSidebarDock";
import { useChatWorkspace } from "./chat-workspace-context";
import {
  BlockContextProvider,
  type BlockContextValue,
} from "@/components/render/block-context";
import { parseBlocks } from "@/lib/chat/blocks-parser";
import { canPlaceAsideBeside } from "@/lib/chat/aside-layout";
import { patchBlockContent } from "@/lib/chat/block-patch";
import { invalidateDocCaches } from "@/lib/queries/documents";
import { invalidateTaskCaches } from "@/lib/queries/tasks";
import {
  extractConversationSources,
  type ConversationSource,
} from "@/lib/chat/conversation-sources";
import type {
  ChatMessage,
  ModelCatalog,
  ModelOption,
} from "@/lib/chat/types";
import type { MessageImage } from "@/lib/extensions/types";

/**
 * ChatStream 上报给外层的值。
 *
 * 顶栏的标题 / 保存状态都来自消息流内部（sync 与 stream），由
 * ChatStream 通过回调报给页面层；侧栏已经上提到 `/c` layout，不再依赖这里。
 */
type StreamMeta = {
  /** 已落库的会话 id；/c/new 在首条消息保存前是 null。 */
  conversationId: string | null;
  /** 服务端生成的标题（首条消息落库时产生）。 */
  title: string | null;
  saving: boolean;
  /**
   * 侧边栏占位条目的预览文字。非 null 表示"这条对话是本页刚发起的、服务端
   * 还没有它"，侧边栏据此显示一个 loading 的占位行。
   *
   * 取自**路由参数** conversationId 而不是 sync.conversationId：后者保存成功
   * 就有值了，而那时列表可能还没刷新完，占位会先消失、留一帧空白。
   */
  pendingPreview: string | null;
  /** 当前对话来源（用户上传图片 / 文件 / 链接），从实时消息派生，含未落库新对话。 */
  sources: ConversationSource[];
};

const EMPTY_META: StreamMeta = {
  conversationId: null,
  title: null,
  saving: false,
  pendingPreview: null,
  sources: [],
};

/**
 * 消息流：持有 `useChatStream` 与 `useConversationSync`，渲染消息区与输入栏。
 *
 * **这是唯一需要靠 `key` 重挂的部分**——`useChatStream` 的消息状态是
 * `useState(() => initialMessages ?? [])`，只在挂载那一刻读一次，切换对话时
 * 不重挂就读不到新对话的消息。
 *
 * 反过来，**不在这个组件里的东西都不会重挂**：顶栏的模型选择、侧边栏的展开
 * 状态与搜索词、列表的滚动位置，切换对话时全部保留（以前整个面板都挂着 key，
 * 侧边栏每次都被重建，搜索词和滚动位置也就每次都丢）。
 */
function ChatStream({
  conversationId = null,
  initialMessages,
  initialPrompt,
  initialImage,
  model,
  activeModel,
  fallbackModel,
  supportsTools = false,
  catalog,
  catalogLoading,
  onModelChange,
  onMetaChange,
}: {
  /** 服务端已存在的会话 id；/c/new 时为 null，会在发出第一条消息时创建。 */
  conversationId?: string | null;
  /** 历史消息。由外壳从 Query 缓存取来（首屏那份来自 SSR 预取 + hydrate）。 */
  initialMessages?: ChatMessage[];
  initialPrompt?: string;
  /** `/c/new?image=` 预挂的库内图片（只进待发送区，不自动发送）。 */
  initialImage?: ImageAttachRef;
  /** 用户的选择（可能是 Auto）；选择器按它显示，会话也按它落库。 */
  model: ModelOption;
  /** 解析后的真实模型（Auto 已在上一层解析）；请求只发它。 */
  activeModel: ModelOption;
  /** Auto 在目录到达前的服务端默认值（选择器 Auto 行与请求解析共用）。 */
  fallbackModel?: ModelOption | null;
  /** 当前模型能否调工具；决定提示词里组件那一节的兜底措辞（见 buildChatSystemPrompt）。 */
  supportsTools?: boolean;
  /** 模型目录（选择器面板用；与 supportsTools 同一份）。 */
  catalog: ModelCatalog | null;
  catalogLoading: boolean;
  onModelChange: (next: ModelOption) => void;
  /** 把顶栏要显示的值报给上层。引用必须稳定（上层用 useCallback 保证）。 */
  onMetaChange: (meta: StreamMeta) => void;
}) {
  // 提示词里包含"当前注册了哪些区块"，必须等客户端 Registry 初始化完成后再取。
  // 做成函数而不是常量：系统提示词里的区块清单按**本轮输入**裁剪（任务 5a），
  // 第一轮问文案、第五轮问落地页，需要的清单不一样。
  // useCallback 固定引用，避免每次渲染都让 useChatStream 的 sendMessage 重建。
  const buildPrompt = useCallback(
    (userText: string) =>
      buildChatSystemPrompt(
        userText,
        supportsTools,
        // 块偏好节（§4.2）：发送那一刻从 store 取快照——getState 而非订阅，
        // 用户中途改偏好下一轮就生效，且不因偏好变化重建 stream 回调。
        blockPrefsPromptSection(usePrefsStore.getState().prefs),
      ),
    // 变了必须重建：提示词的兜底条款里有"能不能调工具"这一支。
    [supportsTools],
  );

  const stream = useChatStream({
    providerId: activeModel.providerId,
    model: activeModel.modelId,
    // 只给服务端日志用：让它能把同一段对话的事件串起来（见 hook 内注释）。
    conversationId,
    systemPrompt: buildPrompt,
    initialMessages,
  });

  // 鲁姆的状态跟随这一轮流式对话（方案 §3.1 的事件源）。
  useMascotChatBinding(stream);

  const queryClient = useQueryClient();
  // 派发任务 / 整理落库后刷新共享缓存：右栏上下文面板与通知、文档列表保持同步。
  const streamStage = stream.streamStatus?.stage ?? null;
  useEffect(() => {
    if (streamStage === "task_dispatched") {
      invalidateTaskCaches(queryClient);
    } else if (streamStage === "wiki_upsert_done") {
      invalidateDocCaches(queryClient);
    }
  }, [streamStage, queryClient]);

  // 来源只依赖用户消息（条数变化即新消息 / 清空）：不必跟着流式 delta 每帧重算。
  const userMessageCount = stream.messages.reduce(
    (count, message) => count + (message.role === "user" ? 1 : 0),
    0,
  );
  const conversationSources = useMemo(
    () => extractConversationSources(stream.messages),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 用户消息只增不改，条数变化即重算
    [userMessageCount],
  );

  // 把对话同步到服务端：首次发送时创建会话，每轮结束后落库（见 hook 内注释）。
  // 这里记的是**用户的选择**（可能是 auto），不是解析后的具体模型——
  // 刷新后选择器要还原成同一个选项（/c/[id] 见到 auto 会直接还原）。
  const sync = useConversationSync({
    conversationId,
    providerId: model.providerId,
    modelId: model.modelId,
    messages: stream.messages,
    isStreaming: stream.isStreaming,
  });

  /**
   * 会话 id 一旦出现就补进 stream（/c/new 的第一轮结束时由 sync 创建出来）。
   *
   * 补这一步是因为 `replaceState` 只改地址栏、不会改 props（见下面 pendingPreview
   * 的注释），光靠路由参数这里永远拿不到新建会话的 id —— 不补的话，
   * 之后每一轮的请求都还带着 null，服务端日志就只能串单轮、串不起整段对话。
   */
  const { setConversationId } = stream;
  useEffect(() => {
    setConversationId(sync.conversationId ?? null);
  }, [setConversationId, sync.conversationId]);

  /**
   * 侧边栏占位条目的预览文字：首条消息已发出、但服务端还没有这条会话。
   *
   * 判据用**路由参数** `conversationId` 而不是 `sync.conversationId`：后者在
   * 保存成功那一刻就有值了，而此时列表可能还没刷新完——占位会先撤掉、真实
   * 条目还没来，中间空一帧。路由参数在 /c/new 期间恒为 null（`replaceState`
   * 不会改 React 的 props），所以这个信号会一直保持到侧边栏自己看到真实条目。
   */
  const pendingPreview = conversationId
    ? null
    : (stream.messages.find((m) => m.role === "user")?.content ?? null);

  // 顶栏在上一层，这里把要用到的值报上去。依赖都是基本值 / 稳定引用，
  // 不会因为上报动作本身再次触发（setState 用的对象每次新建，但依赖没变）。
  useEffect(() => {
    onMetaChange({
      conversationId: sync.conversationId ?? null,
      title: sync.title ?? null,
      saving: sync.saving,
      pendingPreview,
      sources: conversationSources,
    });
  }, [
    onMetaChange,
    sync.conversationId,
    sync.title,
    sync.saving,
    pendingPreview,
    conversationSources,
  ]);

  // 首次进入页面如果带了 initialPrompt（例如首页表单 / 知识库「生成主题」
  // 跳过来的 /c/new?q=...），自动把 prompt 作为首条用户消息发起请求。
  //
  // 必须用 ref 兜住重复触发：dev 的 StrictMode 会把挂载期的 effect 双跑一遍，
  // 而两次调用拿到的都是**同一份初始闭包**——`isStreaming` 仍是 false、
  // `messages` 仍是空数组，两道判断拦不住，于是同一个提问被发两遍
  // （界面上两条一模一样的用户消息 + 两个"正在思考"）。ref 在双跑之间不会被
  // 重置，正是这类"只该发生一次"的副作用该用的守卫
  // （同 `use-conversation-sync` 对 StrictMode 双跑的处理）。
  const initialPromptSent = useRef(false);
  useEffect(() => {
    if (!initialPrompt || initialPromptSent.current) return;
    if (stream.isStreaming || stream.messages.length > 0) return;
    initialPromptSent.current = true;
    stream.sendMessage(initialPrompt);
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

  /**
   * 就地编辑一个块的 props：改的是消息 content 里那一段，其余保持原样。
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

  /** 消息区滚动容器：滚动跟随要直接读它的尺寸。 */
  const mainRef = useRef<HTMLElement | null>(null);

  /**
   * 对话阶段轨道（Qoder 式）：一轮问答 = 一个可跳转节点（提问 + 回答片段）。
   *
   * 按消息条数 + 末条回答是否收尾来记忆，而不是按 messages 引用：流式期间
   * messages 每来一个 delta 就是新数组，重算会让整列横条跟着每帧重渲染；
   * 用户提问本身不会被就地编辑，条数变化（新提问 / 新回答落位）或流式收尾
   * （AI 回答片段落定）才需要刷新。
   */
  const lastAssistantDone = stream.messages[stream.messages.length - 1]?.done !== false;
  const turns = useMemo<ChatTurn[]>(() => {
    const out: ChatTurn[] = [];
    for (let i = 0; i < stream.messages.length; i += 1) {
      const m = stream.messages[i];
      if (m.role !== "user") continue;
      // 该轮 AI 回答：紧随提问之后、下一条用户提问之前的全部 assistant 消息。
      const answers: string[] = [];
      for (let j = i + 1; j < stream.messages.length; j += 1) {
        const next = stream.messages[j];
        if (next.role === "user") break;
        if (next.role === "assistant" && next.content.trim()) {
          answers.push(next.content.trim());
        }
      }
      out.push({
        id: m.id,
        text: m.content.trim(),
        answer: answers.join("\n\n"),
        round: out.length + 1,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 理由见上
  }, [stream.messages.length, lastAssistantDone]);

  /** 当前视口读到的那一轮：圆点里加深的那一颗。 */
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  /** 阶段点跳转请求（nonce 区分"新的一次"，见 MessageList 的注释）。 */
  const [jumpRequest, setJumpRequest] = useState<{
    id: string;
    nonce: number;
  } | null>(null);
  const jumpNonce = useRef(0);
  const jumpToTurn = useCallback((id: string) => {
    jumpNonce.current += 1;
    setJumpRequest({ id, nonce: jumpNonce.current });
  }, []);

  // 当前轮高亮的唯一标准：**用户提问本身是否在视口里**，不拿 AI 回答的位置推断。
  //
  // 规则（与 Trae 对齐）：
  //   1. 触底吸附：距底 ≤ 24px → 高亮最后一轮（刚发完消息 / 看最新回答时最稳）；
  //   2. 视口里有一条或多条用户提问 → 取**最上面**那条可见提问；
  //   3. 一条可见提问都没有（提问已滚出屏幕、正在读一段长回答）→ 保持该轮
  //      不闪，取最后一条顶边已在视口上方的提问。
  //
  // 不能直接拿"视口顶部落在哪一轮"当规则：滚到底时视口顶部往往是上一条回答
  // 的尾部，高亮会停在上一轮——那就是按 AI 回答算了。
  // 每条用户气泡带 data-chat-turn（见 MessageBubble），DOM 顺序即消息顺序，
  // 所以一遍 querySelectorAll 就能拿到；rAF 合并高频 scroll 事件。
  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;

    /** 距底多少像素内算"到底"：容忍滚动取整 / 亚像素。 */
    const BOTTOM_SNAP = 24;

    let frame = 0;
    const update = () => {
      frame = 0;
      const rect = el.getBoundingClientRect();
      const nodes = el.querySelectorAll<HTMLElement>("[data-chat-turn]");

      // 1) 触底吸附：最后一轮无条件高亮（哪怕它的提问已经滚出视口）。
      if (el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SNAP) {
        const last = nodes[nodes.length - 1]?.dataset.chatTurn ?? null;
        if (last) {
          setActiveTurnId((prev) => (prev === last ? prev : last));
          return;
        }
      }

      // 2) 视口里最上面的用户提问。3) 兜底：最后一条已滚到视口上方的提问。
      let firstVisible: string | null = null;
      let lastAbove: string | null = null;
      for (const node of nodes) {
        const r = node.getBoundingClientRect();
        if (r.top < rect.bottom && r.bottom > rect.top) {
          if (firstVisible === null) firstVisible = node.dataset.chatTurn ?? null;
        }
        if (r.top < rect.top) lastAbove = node.dataset.chatTurn ?? null;
      }
      const next = firstVisible ?? lastAbove;
      if (!next) return;
      setActiveTurnId((prev) => (prev === next ? prev : next));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    update();
    el.addEventListener("scroll", onScroll, { passive: true });

    // 视口伸缩 / 补充内容撑高时，提问的可见性会变但不会发 scroll：
    // 观察滚动容器与内容列，任何尺寸变化都重算一次（等价于 IO 的触发时机）。
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(onScroll) : null;
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);

    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [stream.messages.length]);

  // 阶段轨道要有地方站：正文列（max-w-3xl = 768）两侧得各留 ~40px 的横条槽位。
  // 侧栏/文档栏展开后聊天区可能不够宽，逐帧 CSS 判断不了，这里实测滚动区宽度；
  // 放不下就不渲染，避免圆点压正文或溢到侧栏上。
  const [railRoom, setRailRoom] = useState(false);
  // 块编辑 / 追问面板能否与气泡**并排**（同一次实测）：视口断点不可靠——
  // 侧栏展开后聊天区可能只有 ~1340px，`2xl:` 仍成立但两栏根本放不下，
  // 结果是正文左半截与面板右半截一起被裁（见 lib/chat/aside-layout.ts）。
  const [asideRoom, setAsideRoom] = useState(false);
  useEffect(() => {
    const el = mainRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const check = () => {
      setRailRoom(el.clientWidth - 32 >= 768 + 80);
      setAsideRoom(canPlaceAsideBeside(el.clientWidth));
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 块的交互上下文：对话里的块（图表等）拿到它之后，就能发起追问。
  // 追问**不直接发送**：填进输入框当草稿，由用户确认/修改后点发送——
  // 一次点击替用户拟好话，但发不发、发什么都还是用户说了算。
  // nonce 让 InputBar 能感知"同一条追问被点了两次"（引用不同的对象）。
  const { sendMessage, isStreaming } = stream;
  const [askDraft, setAskDraft] = useState<{
    text: string;
    images?: MessageImage[];
    nonce: number;
  } | null>(null);
  const nonceRef = useRef(0);

  const blockCtx = useMemo<BlockContextValue>(
    () => ({
      ask: (prompt: string, images?: MessageImage[]) => {
        nonceRef.current += 1;
        setAskDraft({ text: prompt, images, nonce: nonceRef.current });
      },
      canAsk: !isStreaming,
      // 追问面板用：用户在面板里写完问题、点发送即发（面板本身就是确认环节）。
      sendFollowUp: (prompt: string) => {
        void sendMessage(prompt);
      },
      patch: () => {},
      canPatch: false,
      // 面板级兜底：气泡会用自己的 message.done 覆盖它，这里只是给
      // 不在消息里的块（预览 / 分享）一个明确语义。
      streaming: isStreaming,
      // 对话流是"活世界"：房间块可传送、会话落 localStorage（世界块方案 §四）
      surface: "chat",
      // 并排面板的可用宽度（实测，随侧栏 / 文档栏展开收起变化）。
      asideRoom,
    }),
    [isStreaming, asideRoom],
  );

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      {/* 阶段轨道浮层与滚动区同域：外层不滚，横条/预览才能钉在视口中线。 */}
      <div className="relative flex min-h-0 flex-1">
        {/* 中部对话流（可滚动）。ref 交给 MessageList：跟随滚动需要读
            scrollHeight / clientHeight，而滚动容器是这里，不是列表本身。
            overflow-x: clip——块编辑面板并排布局的过渡动画里，面板的起始位置
            在气泡右侧（气泡还没左移），会瞬时伸出容器右缘；clip 让超界内容
            直接裁掉（视觉上面板从右缘滑入），而不是把整个页面撑出一条用不上的
            横向滚动条。clip 不影响纵向滚动（与 auto 组合是合法的）。
            纵向 flex：内容列撑不满时也要占满整高，输入栏才能靠 mt-auto 贴底。 */}
        <main
          ref={mainRef}
          className="flex flex-1 flex-col overflow-y-auto px-4 [overflow-x:clip]"
        >
          {/* 内容列 + 吸底输入栏同在一个滚动容器里：输入栏不再占掉滚动区
              下面的一整行，滚动条才能从顶到底完整贯通（否则右下角缺一节）。 */}
          <div className="flex flex-1 flex-col">
            {stream.messages.length === 0 ? (
              <EmptyState onPick={onPickPrompt} />
            ) : (
              <BlockContextProvider value={blockCtx}>
                <MessageList
                  messages={stream.messages}
                  isStreaming={stream.isStreaming}
                  onPatchBlock={patchBlock}
                  scrollRef={mainRef}
                  streamStatus={stream.streamStatus}
                  jumpRequest={jumpRequest}
                />
              </BlockContextProvider>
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

            {/* 输入栏吸在滚动容器底边（sticky）：它在内容流末尾，滚到底时正好
                落在最后一条消息下面，不会盖住内容；上滚时钉在视口底边，
                bg-card 与对话圆角卡片同底，让经过它背后的消息不透出来。
                -mx-4：抵消 <main> 的左右内边距，保持原先的整行宽度。 */}
            <div className="sticky bottom-0 z-20 -mx-4 mt-auto shrink-0 bg-card">
              <InputBar
                isStreaming={stream.isStreaming}
                onSend={stream.sendMessage}
                onStop={stream.stop}
                onReset={onReset}
                draft={askDraft ?? undefined}
                conversationId={sync.conversationId ?? conversationId}
                model={model}
                onModelChange={onModelChange}
                fallbackModel={fallbackModel}
                catalog={catalog}
                catalogLoading={catalogLoading}
                usage={stream.totalUsage}
                initialImage={initialImage}
              />
            </div>
          </div>
        </main>

        {/* 对话阶段轨道：长对话时的跳转横条。直接吸附在聊天区左缘
            （历史侧栏右边）；不参与滚动。 */}
        {turns.length >= 3 && railRoom ? (
          <ChatTurnRail
            turns={turns}
            activeId={activeTurnId}
            onJump={jumpToTurn}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * 对话面板内层：顶栏 + 侧边栏 + 消息流。
 *
 * 这一层会随会话切换重挂——`/c/<id>` 的动态段参数变化会重建页面组件。
 * 因此这里只保留会话相关的临时状态；左右侧栏与它们的展开状态、
 * 已选文档、预览滚动位置都在 `/c` layout 的 `ChatWorkspace` 里常驻。
 */
function ChatPanelInner({
  title,
  conversationId = null,
  initialMessages,
  initialModel,
  fallbackModel = null,
  initialPrompt,
  initialImage,
  conversationLoading,
  conversationError,
}: {
  title: string;
  /** 服务端已存在的会话 id；/c/new 时为 null。 */
  conversationId?: string | null;
  /** 历史消息，来自 Query 缓存。 */
  initialMessages?: ChatMessage[];
  /** 该会话上次使用的模型；决定刷新后下拉框显示什么。 */
  initialModel?: ModelOption | null;
  /** Auto 在模型目录到达前的落点（服务端按"第一个已配置供应商"算出）。 */
  fallbackModel?: ModelOption | null;
  initialPrompt?: string;
  /** `/c/new?image=` 预挂的库内图片（只进待发送区，不自动发送）。 */
  initialImage?: ImageAttachRef;
  /** 会话数据是否仍在取：只影响中间内容区，侧栏保持常驻。 */
  conversationLoading: boolean;
  /** 会话取数失败：同样只在中间区展示，侧栏仍可操作。 */
  conversationError: string | null;
}) {
  const {
    sidebarOpen,
    toggleSidebar,
    openMobileSidebar,
    setActiveConversationId,
    setPending,
    setConversationSources,
  } = useChatWorkspace();

  // 新会话默认 Auto（跟随默认模型）；已有会话沿用上次的选择（可能是具体模型）。
  const [model, setModel] = useState<ModelOption>(
    () => initialModel ?? AUTO_MODEL,
  );

  // 中间内容区是否已可渲染消息流（加载 / 出错时不挂 ChatStream）。
  const conversationReady = !conversationLoading && !conversationError;

  // 顶栏嵌在四周留边的圆角卡片里，通知铃铛（AppShell 固定浮层）要跟着顶栏
  // 垂直居中对齐，而不是停在贴顶页面的位置。实测顶栏位置后回报给壳层。
  const headerRef = useRef<HTMLElement>(null);
  const setBellTop = useShellTopInset();
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      // 铃铛按钮 size-8（32px），在 header 内垂直居中。
      setBellTop(Math.round(rect.top + (rect.height - 32) / 2));
    };
    measure();
    window.addEventListener("resize", measure);
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => {
      window.removeEventListener("resize", measure);
      ro?.disconnect();
      setBellTop(10);
    };
  }, [setBellTop]);

  // 消息流上报上来的值（标题 / 保存状态）。
  const [meta, setMeta] = useState<StreamMeta>(EMPTY_META);
  const onMetaChange = useCallback((next: StreamMeta) => setMeta(next), []);

  /**
   * 模型目录（`GET /api/models`）。**由这一层统一拉取**，两个消费者共用：
   *   - 输入卡片里的模型选择器（面板清单）；
   *   - 下面的 supportsTools 判定。
   *
   * 放在这里而不是选择器内部：ChatStream 会随会话切换重挂，目录若跟着它取，
   * 每切一次对话就多一次请求，还会出现"选择器有目录、supportsTools 没目录"
   * 的两份状态。
   */
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/models")
      .then((r) => r.json() as Promise<ModelCatalog>)
      .then((data) => {
        if (!cancelled) setCatalog(data);
      })
      .catch((e) => {
        console.error("[ChatPanel] 拉取模型目录失败：", e);
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** 这一轮真正要用的模型：Auto 在这里解析成具体供应商 / 模型。 */
  const activeModel = useMemo(
    () => resolveChatModel(model, catalog, fallbackModel ?? undefined),
    [model, catalog, fallbackModel],
  );

  /**
   * 当前模型能不能调工具（ModelInfo.supportsTools，随 /api/models 一起下来）。
   *
   * 系统提示词是在**客户端**生成的，所以"本轮有没有工具"必须在这里就知道，
   * 才能决定组件那一节的兜底措辞：有工具 → 允许"先 describe_component 取签名再用"；
   * 没工具 → 未给签名的 kind 一律禁用（见 docs/01-渲染与块管线/组件签名获取策略.md §6.4）。
   *
   * 目录到达之前按"没有工具"处理：那几毫秒里发出消息的概率极低，
   * 而保守措辞的最坏结果只是少用一个组件，不会出错。
   */
  const supportsTools = useMemo(() => {
    if (!catalog) return false;
    const provider = catalog.providers.find(
      (p) => p.id === activeModel.providerId,
    );
    return (
      provider?.models.find((m) => m.id === activeModel.modelId)
        ?.supportsTools === true
    );
  }, [catalog, activeModel.providerId, activeModel.modelId]);

  // 切换对话时立刻作废上一份上报值，否则顶栏会先显示一帧**上一个对话**的标题。
  // 这是 React 认可的"渲染时调整 state"写法：会立即重渲染，不会把那帧旧内容
  // 提交到 DOM。
  const [metaOwner, setMetaOwner] = useState<string | null>(conversationId);
  if (metaOwner !== conversationId) {
    setMetaOwner(conversationId);
    setMeta(EMPTY_META);
  }

  // 当前打开的会话：优先用服务端已落库的 id（/c/new 在首条消息保存后才会拿到）。
  const activeConversationId = meta.conversationId ?? conversationId;
  // 标题优先用服务端生成的（首条消息落库时产生），否则用调用方给的名字。
  const headerTitle = meta.title ?? title;

  // 把"当前会话 / 新会话占位行"回报给 `/c` layout 的侧栏。
  // 页面切换会话会重挂，挂载后把最新值重新上报一次即可。
  useEffect(() => {
    setActiveConversationId(activeConversationId);
  }, [activeConversationId, setActiveConversationId]);

  useEffect(() => {
    setPending(
      meta.pendingPreview
        ? { preview: meta.pendingPreview, saving: meta.saving }
        : null,
    );
  }, [meta.pendingPreview, meta.saving, setPending]);

  // 把当前对话来源回报给右栏上下文面板；切走时清空，避免残留上一段对话。
  useEffect(() => {
    setConversationSources(meta.sources);
  }, [meta.sources, setConversationSources]);

  useEffect(() => () => setConversationSources([]), [setConversationSources]);

  /**
   * 聊天区滚动条占宽：右缘的文档侧栏开关是 `absolute right-0`（按聊天区
   * 定位，不按正文），有滚动条时会压在上面，长对话拖滚动条会被挡住。
   * 实测 `<main>` 的「边框盒 − 内容盒」就是滚动条宽度；无滚动条 /
   * 覆盖式滚动条时为 0，手柄照旧贴边。
   */
  const bodyRef = useRef<HTMLDivElement>(null);
  const [scrollbarInset, setScrollbarInset] = useState(0);
  useEffect(() => {
    const scroller = bodyRef.current?.querySelector<HTMLElement>("main");
    if (!scroller) return;

    const measure = () => {
      const width = scroller.offsetWidth - scroller.clientWidth;
      setScrollbarInset((prev) => (prev === width ? prev : width));
    };
    const ro =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;

    // 内容区在「空态 ↔ 消息列表」之间切换时会换成另一个元素，
    // 换一次就重新观察（监听子节点变化，避免挂着已卸载的节点）。
    let observed: Element | null = null;
    const observeContent = () => {
      const child = scroller.firstElementChild;
      if (child === observed) return;
      if (observed) ro?.unobserve(observed);
      observed = child;
      if (child) ro?.observe(child);
    };
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            observeContent();
            measure();
          })
        : null;

    observeContent();
    ro?.observe(scroller);
    mo?.observe(scroller, { childList: true });
    measure();
    window.addEventListener("resize", measure);

    return () => {
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", measure);
    };
    // 切换会话时 ChatStream 重挂、`<main>` 换成新元素，必须重新绑定；
    // 加载态先渲染占位（没有 <main>），数据就绪后要再绑一次。
  }, [conversationId, conversationReady]);

  return (
    // 圆角主卡片由外层 ChatWorkspace 统一包裹（与右侧文档栏合为一体），
    // 这里只负责卡片左半边的纵排：顶栏 + 消息流 + 输入栏。
    <div className="flex h-full min-h-0 flex-col">
      {/* 顶部 navbar：会话名 + 保存状态。
          品牌 Logo 已在左轨常驻，这里不再重复，把宽度留给会话名。
          模型选择在输入卡片工具条里（对齐 Qoder 的 composer），顶栏只留会话信息。
          底栏是透明的一体化输入框（InputBar）。账号/主题入口在左轨底部。 */}
      <header ref={headerRef} className="sticky top-0 z-30 shrink-0 bg-card">
        {/* pr-16：给右上角固定通知铃铛让出右缘空间，避免顶栏内容被铃铛遮挡/拦截点击。 */}
        <div className="flex h-14 w-full items-center gap-2 px-3 pr-16">
          {/* 移动端左轨入口（<lg 才显示）。 */}
          <RailMenuButton />
          {/* 侧边栏开关：桌面折叠/展开，窄屏弹出抽屉。
              两个按钮互斥地出现，避免同一位置出现两种语义。 */}
          <button
            type="button"
            onClick={toggleSidebar}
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
            onClick={openMobileSidebar}
            title="打开侧边栏"
            className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-card hover:text-foreground lg:hidden"
          >
            <PanelLeft className="size-4" />
          </button>

          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">
              {headerTitle}
            </span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {/* 保存状态：只在"保存中"这一瞬态才出现。"已保存"是常驻文案，
                容易被误解成"已存成文档"（那是输入卡片工具条里的「存为文档」），
                平时不占地方。 */}
            {meta.saving ? (
              <span className="hidden text-2xs text-muted-foreground sm:inline">
                保存中…
              </span>
            ) : null}
          </div>
        </div>
      </header>

      {/* 主体：中间内容区 + 右缘文档侧栏开关。
          左右侧栏本体在 `/c` layout 的 ChatWorkspace 里，不随本页重挂。
          用 min-h-0 让子级能真正滚动——否则 flex 子项会按内容撑高，
          消息流溢出到页面外而不是在自己的容器里滚。 */}
      <div ref={bodyRef} className="relative flex min-h-0 flex-1">
        {/* 右栏悬浮 tab：右缘垂直居中的三 Tab 胶囊（我的文档 / 产出 / 上下文），
            替代原来的单个固定按键。桌面展开后隐藏（收回由右栏头部负责），
            窄屏保留并打开抽屉。right 用实测滚动条宽度让开滚动条。 */}
        <ChatSidebarDock scrollbarInset={scrollbarInset} />

        {/* 中间内容区随会话切换：加载 / 出错 / 消息流只换这一块。
            左右侧栏始终在它外面挂载，所以右侧栏已选文档与阅读位置不会丢。 */}
        {conversationLoading ? (
          <div className="flex min-w-0 flex-1 items-center justify-center text-sm text-muted-foreground">
            正在载入对话…
          </div>
        ) : conversationError ? (
          <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
            <p className="text-sm font-medium text-foreground">这个对话没能载入</p>
            <p className="text-xs text-muted-foreground">{conversationError}</p>
            <Link
              href="/docs/all"
              className="mt-2 text-xs text-primary underline-offset-2 hover:underline"
            >
              回到全部文档
            </Link>
          </div>
        ) : (
          // key 只加在消息流上：切换对话时只有它重挂，侧边栏和顶栏都原地不动。
          <ChatStream
            key={conversationId ?? ""}
            conversationId={conversationId}
            initialMessages={initialMessages}
            initialPrompt={initialPrompt}
            initialImage={initialImage}
            model={model}
            activeModel={activeModel}
            fallbackModel={fallbackModel}
            supportsTools={supportsTools}
            catalog={catalog}
            catalogLoading={catalogLoading}
            onModelChange={setModel}
            onMetaChange={onMetaChange}
          />
        )}
      </div>
    </div>
  );
}

/**
 * 对话面板外壳：只负责本页取数与内容区。
 *
 * 左右侧栏（以及展开状态、已选文档、预览滚动位置）都挂在 `/c` layout 的
 * `ChatWorkspace` 上，不随 `/c/<id>` 参数变化重挂；本页只渲染顶栏 +
 * 中间内容区（加载 / 出错 / 消息流）。
 *
 * `ChatStream` 仍然只在数据就绪后才挂载：`useChatStream` 的消息状态是
 * `useState(() => initialMessages ?? [])`，只在挂载那一刻读一次，提前挂
 * 会让数据进不到初始状态（旧实现里的空白对话问题）。
 *
 * 三条路径分别落在哪：
 *   - 首屏（刷新 / 分享进入）：SSR 预取已 hydrate 进缓存 → 同步命中 → 直接渲染消息流
 *   - 切换对话：命中内存缓存 → 直接换消息流；没命中 → 中间短暂 loading，侧栏不动
 *   - /c/new：conversationId 为 null，不查询 → 直接渲染空消息流
 *
 * 页面本身会随动态段参数重建，所以重挂范围收在最内层的 ChatStream 上；
 * 侧栏不受影响。
 */
export function ChatPanel(props: {
  title: string;
  conversationId?: string | null;
  initialModel?: ModelOption | null;
  /** Auto 在模型目录到达前的落点（服务端按"第一个已配置供应商"算出）。 */
  fallbackModel?: ModelOption | null;
  initialPrompt?: string;
  /** `/c/new?image=` 预挂的库内图片（只进待发送区，不自动发送）。 */
  initialImage?: ImageAttachRef;
}) {
  const conversationId = props.conversationId ?? null;

  const { data, isPending, error } = useQuery({
    queryKey: conversationKey(conversationId ?? ""),
    queryFn: ({ signal }) => fetchConversation(conversationId ?? "", signal),
    // /c/new 还没有 id，不用查。
    enabled: Boolean(conversationId),
  });

  // 取数状态只影响中间内容区；侧栏在 layout 里常驻，不参与本页的重挂。
  const conversationLoading = Boolean(conversationId) && isPending;
  // 客户端重新取数时会话可能已被删除（首屏由服务端 notFound() 拦掉了）。
  const conversationError = conversationId && error ? error.message : null;

  return (
    <ChatPanelInner
      {...props}
      initialMessages={data?.messages ?? []}
      conversationLoading={conversationLoading}
      conversationError={conversationError}
    />
  );
}
