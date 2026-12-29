"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { ChatMessage } from "@/lib/chat/types";
import { messageImageKey } from "@/lib/media/message-image";
import {
  conversationKey,
  conversationsRootKey,
  type ConversationPayload,
} from "@/lib/queries/conversation";

/**
 * 把对话从"内存里的一段数组"变成"服务端有记录的一段对话"。
 *
 * 三条设计原则：
 *
 * 1. **用到才建**。进入 /c/new 不会立刻写一条空会话进库——
 *    用户点了「新对话」然后走开的概率很高，那些空记录会淹掉项目列表。
 *    真正发出第一条消息时才创建会话，然后原地把地址栏换成 /c/<真实 id>。
 *
 * 2. **地址栏用 history.replaceState 而不是 router.replace**。
 *    /c/new → /c/<id> 是同一个页面的参数变化；走 Next 的路由跳转会让 RSC 重新渲染，
 *    ChatPanel 拿到新的 initialMessages 后整体重挂，正在流式输出的内容会被清掉。
 *    replaceState 不改 React 的页面树（props 仍是 /c/new 那份），用户按刷新时又能
 *    正确落到真实会话上。
 *    注意：Next 15 会给 replaceState 打补丁并同步更新 `usePathname()`（会立刻变成
 *    `/c/<id>`），所以任何"以 pathname 为 key 重挂"的组件（如 PageTransition）必须
 *    把 `/c/*` 视为同一张页面，否则会在这里把刚输出完的对话重挂成空对话。
 *
 * 3. **流式过程中不落库**。只在"这一轮结束了"（isStreaming 变 false）之后同步一次，
 *    并且用签名去重，避免无关的重渲染又发一遍请求。
 *    同步是整批 upsert 语义（见 /api/conversations/[id]/messages），因此天然幂等。
 */

export interface ConversationSyncState {
  /** 真实会话 id；用户还没发过消息时为 null。 */
  conversationId: string | null;
  /** 服务端根据首条用户输入生成的标题；未生成时为 null。 */
  title: string | null;
  saving: boolean;
  error: string | null;
  /** 清空对话：先清本地消息，再把服务端记录收敛为空。 */
  clear: () => Promise<void>;
}

export function useConversationSync(options: {
  /** 首屏从服务端带来的会话 id；/c/new 时为 null。 */
  conversationId: string | null;
  providerId: string;
  modelId: string;
  /** 实时消息（来自 useChatStream）。 */
  messages: ChatMessage[];
  isStreaming: boolean;
}): ConversationSyncState {
  const { conversationId, providerId, modelId, messages, isStreaming } = options;
  // 落库成功后要把最新数据写回缓存，否则切换对话会读到旧内容（见 persist 内注释）。
  const queryClient = useQueryClient();

  const [id, setId] = useState<string | null>(conversationId);
  /**
   * id 的 ref 副本：**persist 里一律读它，state 那份只用来渲染**。
   *
   * 为什么不能直接用 state 的 id：persist 会在内部 setId（/c/new 的第一次
   * 保存要先创建会话），而 id 一旦进 effect 的依赖数组，setId 就会让 effect
   * **立刻重跑**——那时第一次保存的 POST messages 还在途中、savedSignature
   * 也还没写上，于是第二个请求带着同一批 message id 并发发出；服务端两边都
   * 查不到这条消息、都走 create，后到的撞主键（P2002），表现就是"新对话
   * 保存失败、侧边栏里也看不到它"。详见 `docs/06-工程与基础设施/技术难点与踩坑记录.md` §9.6。
   */
  const idRef = useRef<string | null>(conversationId);
  const [title, setTitle] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 保存途中内容又变了时，用它再触发一次同步（见 persist 的 finally）。 */
  const [retryTick, setRetryTick] = useState(0);

  /** 上一次成功落库的内容签名，用来跳过重复同步。 */
  const savedSignature = useRef<string>("");
  /** 是否已经清空过：清空后本地消息为空，不应该再触发"创建会话"。 */
  const clearedRef = useRef(false);
  /** 是否有请求正在途中。挡并发——同一个 message id 被两个请求同时 upsert 会撞主键。 */
  const inFlightRef = useRef(false);

  /**
   * 内容签名：id + 长度 + 内容哈希。
   *
   * 为什么要哈希：就地编辑一个块可能只改一个字（长度不变），
   * 只用长度会判成"没变"，编辑结果就不会落库——刷新即丢。
   *
   * 图片也算进签名（张数 + dataUrl 尾部哈希）：画板「发给 AI」重画一张
   * 再发，content 可能一字未变，只看文本会漏存新图。
   */
  const signature = messages
    .map((m) => {
      const imageTail = (m.images ?? [])
        .map((img, index) => messageImageKey(img, index))
        .join("");
      // 任务卡是附加状态：只派发、没有正文变化时也要触发保存（B2）。
      const taskTail = m.task ? `task:${m.task.id}:${m.task.kind}` : "";
      // 文档引用同理：只切换整篇/引用模式也要落库。
      const docRefTail = (m.docRefs ?? [])
        .map((ref) => `${ref.id}:${ref.mode}`)
        .join(",");
      return `${m.id}:${m.content.length}:${hashText(m.content)}:${m.images?.length ?? 0}:${hashText(imageTail)}:${taskTail}:doc:${docRefTail}`;
    })
    .join("|");
  /** 最新签名的 ref：保存完成后要拿它比对"期间内容是否又变了"，闭包里的已过期。 */
  const signatureRef = useRef(signature);
  signatureRef.current = signature;

  useEffect(() => {
    if (isStreaming) return;
    if (messages.length === 0) return;
    if (signature === savedSignature.current) return;
    // 上一个请求还在途中就别再发：同一批 message id 被两个请求同时 upsert
    // 会撞主键（见 idRef 的注释）。这次要存的改动不会丢——保存成功后若发现
    // 内容又变了，会由 retryTick 再补一次。
    if (inFlightRef.current) return;

    let cancelled = false;

    async function persist() {
      inFlightRef.current = true;
      setSaving(true);
      setError(null);
      try {
        let targetId = idRef.current;

        if (!targetId) {
          const created = await fetch("/api/conversations", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ providerId, modelId }),
          });
          const data = (await created.json()) as {
            conversation?: { id: string };
            error?: string;
          };
          if (!created.ok || !data.conversation) {
            throw new Error(data.error ?? `创建会话失败（HTTP ${created.status}）`);
          }
          targetId = data.conversation.id;
          if (cancelled) return;
          idRef.current = targetId;
          setId(targetId);
          // 只改地址栏，不触发导航（见文件头说明）。
          window.history.replaceState(null, "", `/c/${targetId}`);
          // 会话在这一刻已经存在了，列表就该在这里出现它——不要等消息保存完。
          // 以前只挂在"整轮成功"之后，于是消息那步一失败，侧边栏里就看不到
          // 这条其实已经建好的会话（库里却已经躺着一个没有消息的空会话）。
          void queryClient.invalidateQueries({ queryKey: conversationsRootKey });
        }

        const res = await fetch(`/api/conversations/${targetId}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages }),
        });
        const data = (await res.json()) as {
          error?: string;
          title?: string;
          kind?: string;
        };
        if (!res.ok) {
          throw new Error(data.error ?? `保存消息失败（HTTP ${res.status}）`);
        }
        if (!cancelled) {
          // 标题由服务端在首条用户消息落库时生成，回传后同步到顶栏。
          if (data.title) setTitle(data.title);

          // 落库成功后，把这份数据直接写进缓存。
          //
          // 为什么用 setQueryData 而不是 invalidateQueries：invalidate 只是把
          // 条目标成 stale，下次读仍会**先返回旧数据**再后台刷新；而 ChatPanel
          // 的消息状态是挂载那一刻从缓存初始化的，旧数据一旦进去就出不来——
          // 切走再切回会看到编辑前的内容。
          // 直接写最准：手上本来就有最新的 messages，还省掉一次往返。
          queryClient.setQueryData<ConversationPayload>(
            conversationKey(targetId),
            (prev) => ({
              conversation: {
                id: targetId,
                title: data.title ?? prev?.conversation.title ?? "新对话",
                providerId,
                modelId,
                // 首轮派发任务后服务端会把会话升级为 task；以它为准，不回退。
                kind:
                  data.kind === "task"
                    ? "task"
                    : (prev?.conversation.kind ?? "chat"),
                // 新建的会话没有 prev；补齐成"此刻"，让切回来时元信息是完整的。
                createdAt: prev?.conversation.createdAt ?? Date.now(),
                updatedAt: Date.now(),
              },
              messages,
            }),
          );

          // 整轮保存成功后还要再刷一次列表：服务端生成的标题、最后一条消息
          // 的预览都在这一刻才定下来（创建会话那次刷新时它们还没有）。
          void queryClient.invalidateQueries({ queryKey: conversationsRootKey });
        }

        // 签名登记与补存判断**不能挂在 cancelled 上**：dev 的 StrictMode 会把
        // effect 双跑一遍（跑 → cleanup 取消 → 再跑），第二个 run 因 in-flight
        // 守卫提前返回——若第一个 run 成功后不登记签名，这轮内容就会被判成
        // "没存过"，下一次任何风吹草动都重发一遍。ref 写入对已卸载组件也无害。
        savedSignature.current = signature;
        // 保存期间内容又变了（例如用户在保存途中又编辑了一个块）：那次改动
        // 被上面的 in-flight 检查挡掉了，这里补一次，否则它要等到下次内容
        // 变化才落库。
        //
        // 只放在成功分支：失败时若也触发，就会"失败 → 重试 → 再失败"地
        // 无限打下去。失败的内容会在用户下一次改动时随整批消息一起重发
        // （接口是幂等的整批 upsert），那正是顶栏提示说的"稍后自动重试"。
        if (signatureRef.current !== signature) setRetryTick((t) => t + 1);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        inFlightRef.current = false;
        // **无条件**清标志，不看 cancelled：StrictMode 双跑时第一个 run 会被
        // cleanup 取消，而第二个 run 因 in-flight 守卫提前返回——若这里挂在
        // cancelled 上，"保存中…"就永远没人清掉（顶栏从此一直转）。
        // 在途守卫保证此刻不可能有第二个 persist 在跑，清掉是安全的；
        // 组件已卸载时 setState 是 no-op。
        setSaving(false);
      }
    }

    void persist();
    return () => {
      cancelled = true;
    };
    // signature 已经编码了 messages 的内容，因此不必把 messages 本身放进依赖。
    //
    // id **刻意不在**依赖里：persist 会在内部创建会话并 setId，把 id 放进依赖
    // 就等于让它自己把自己重跑一次，从而并发发出两个 POST messages（见 idRef
    // 的注释）。persist 读的是 idRef.current。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, isStreaming, providerId, modelId, retryTick]);

  /** 切换模型时同步到会话上：让"这个会话用什么模型"在刷新后仍然成立。 */
  useEffect(() => {
    if (!id || clearedRef.current) return;
    const controller = new AbortController();
    void fetch(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerId, modelId }),
      signal: controller.signal,
    }).catch(() => {
      // 改模型失败不影响对话本身，静默即可；真正的错误会在发送消息时暴露。
    });
    return () => controller.abort();
  }, [id, providerId, modelId]);

  const clear = useCallback(async () => {
    clearedRef.current = true;
    savedSignature.current = "";
    if (!id) return;
    setSaving(true);
    try {
      // replace: true 表示"服务端应以此为全集"，于是传空数组即清空。
      await fetch(`/api/conversations/${id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [], replace: true }),
      });
      // 服务端清了，缓存也要跟着清：否则切走再切回，旧消息又从缓存里回来了。
      queryClient.setQueryData<ConversationPayload>(
        conversationKey(id),
        (prev) => (prev ? { ...prev, messages: [] } : prev),
      );
      // 列表里的预览还写着清空前的最后一条消息，一起刷掉。
      void queryClient.invalidateQueries({ queryKey: conversationsRootKey });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
      clearedRef.current = false;
    }
  }, [id]);

  return { conversationId: id, title, saving, error, clear };
}

/**
 * djb2 变体：给整条内容算一个短摘要，用于判断"内容是否变了"。
 *
 * 只要求"变了就大概率不一样"，不要求抗碰撞——签名只用来跳过重复保存，
 * 最坏情况也只是多存一次或漏存一次（后者已被长度项挡掉大半）。
 */
function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}
