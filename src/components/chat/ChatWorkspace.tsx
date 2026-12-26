"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import { logEvent } from "@/lib/observability";
import { useMediaQuery } from "@/lib/hooks/use-media-query";
import {
  loadOutputAutoOpenPref,
  loadSeenOutputIds,
  markOutputIdsSeen,
  newOutputRefs,
  saveOutputAutoOpenPref,
  type OutputRevealInput,
} from "@/lib/chat/output-reveal";
import {
  conversationOutputsKey,
  fetchConversationOutputs,
  fetchDocument,
} from "@/lib/queries/documents";
import {
  conversationChangesKey,
  conversationProposalsKey,
  fetchConversationChanges,
  fetchConversationProposals,
} from "@/lib/queries/tasks";
import type { ConversationSource } from "@/lib/chat/conversation-sources";

import { ChatSidebar } from "./ChatSidebar";
import { ChatDocSidebar } from "./ChatDocSidebar";
import {
  ChatWorkspaceContext,
  type ChatWorkspaceValue,
} from "./chat-workspace-context";
import type { DocSidebarTab, DocSidebarViewProps } from "./doc-sidebar-tabs";
import type { PendingConversation } from "./SidebarContent";

/** 桌面端侧边栏展开状态的本地存储键。 */
const SIDEBAR_STORAGE_KEY = "loom:chat-sidebar-open";

/** 桌面端文档侧栏展开状态的本地存储键。 */
const DOC_SIDEBAR_STORAGE_KEY = "loom:chat-doc-sidebar-open";

/** 本轮新产出列表行「新」点最多记多少个 docId。 */
const NEW_OUTPUT_IDS_LIMIT = 30;

/**
 * 聊天工作台：挂在 `/c` layout 上，**不随 `/c/<id>` 参数变化重挂**。
 *
 * 为什么必须放在 layout：Next 的动态段 state key 包含参数值
 * （`createRouterCacheKey` 会把 `[conversationId, id, d]` 拼成 key），
 * 切换会话时页面组件会被重建。侧栏若留在页面里，已选文档、搜索词、
 * 预览滚动位置都会跟着丢；放到 layout 后它们在整个 `/c/*` 生命周期内常驻。
 *
 * 页面（ChatPanel）通过 `ChatWorkspaceContext` 回报当前会话 id 与新会话占位行。
 * 右栏的 Tab / 产出选中 / 自动打开偏好收在这里；「新产出自动弹出」也在这里：
 * 监听当前会话的产出一览做差集（首次只建基线不弹），与任务卡的过渡触发
 * 汇到同一个 `revealOutput`（按 docId 去重、桌面展开不回写展开偏好、窄屏只提示）。
 */
export function ChatWorkspace({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [docSidebarOpen, setDocSidebarOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileDocSidebarOpen, setMobileDocSidebarOpen] = useState(false);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [docSidebarTab, setDocSidebarTab] = useState<DocSidebarTab>("docs");
  const [outputDocId, setOutputDocId] = useState<string | null>(null);
  const [outputProposalId, setOutputProposalId] = useState<string | null>(null);
  const [outputChangeId, setOutputChangeId] = useState<string | null>(null);
  const [outputAutoOpen, setOutputAutoOpen] = useState(true);
  const [hasNewOutput, setHasNewOutput] = useState(false);
  const [newOutputIds, setNewOutputIds] = useState<string[]>([]);
  const [reportedId, setReportedId] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingConversation | null>(null);
  const [conversationSources, setConversationSources] = useState<ConversationSource[]>([]);

  useEffect(() => {
    const stored = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (stored !== null) setSidebarOpen(stored === "1");
    const storedDoc = window.localStorage.getItem(DOC_SIDEBAR_STORAGE_KEY);
    if (storedDoc !== null) setDocSidebarOpen(storedDoc === "1");
    setOutputAutoOpen(loadOutputAutoOpenPref());
    setPrefsLoaded(true);
  }, []);

  // 读到旧值之前不写回，避免把上次的 "1" 先覆盖成默认的 "0"。
  useEffect(() => {
    if (!prefsLoaded) return;
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, sidebarOpen ? "1" : "0");
  }, [sidebarOpen, prefsLoaded]);

  // 路由里的会话 id 优先。`/c/new` 首条消息落库后 replaceState 会被 Next 15
  // 同步进 usePathname（pathname 变成 /c/<id>），这里的 pathId 直接命中真实
  // 会话；页面组件本身仍是 /c/new 那棵（React props 不变），所以还需要页面
  // 通过 setActiveConversationId 回报的 id 作为兜底。
  const pathId =
    pathname === "/c/new"
      ? null
      : pathname.startsWith("/c/")
        ? pathname.slice(3)
        : null;
  const activeId = pathId ?? reportedId;
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;

  // 切换会话时清掉上一段对话的产出选中态与新产出标记，避免右栏残留旧文档。
  useEffect(() => {
    setOutputDocId(null);
    setOutputProposalId(null);
    setOutputChangeId(null);
    setHasNewOutput(false);
    setNewOutputIds([]);
  }, [activeId]);

  const toggleSidebar = useCallback(() => setSidebarOpen((prev) => !prev), []);
  const openMobileSidebar = useCallback(() => setMobileSidebarOpen(true), []);
  const closeMobileSidebar = useCallback(() => setMobileSidebarOpen(false), []);

  const changeDocSidebarTab = useCallback((tab: DocSidebarTab) => {
    setDocSidebarTab(tab);
    if (tab === "outputs") setHasNewOutput(false);
  }, []);

  const changeOutputDocId = useCallback((id: string | null) => {
    setOutputDocId(id);
    if (id) {
      // 文档预览与提案 / 改动预览互斥：打开一篇就退出其余两篇。
      setOutputProposalId(null);
      setOutputChangeId(null);
      setHasNewOutput(false);
      setNewOutputIds((prev) => prev.filter((item) => item !== id));
    }
  }, []);

  /** 选中一篇待签收提案预览（清掉文档 / 改动选中；签收前后的列表高亮靠它）。 */
  const changeOutputProposalId = useCallback((id: string | null) => {
    setOutputProposalId(id);
    if (id) {
      setOutputDocId(null);
      setOutputChangeId(null);
      setHasNewOutput(false);
    }
  }, []);

  /** 选中一条已签收改动（diff 快照）：与文档 / 提案预览互斥。 */
  const changeOutputChangeId = useCallback((proposalId: string | null) => {
    setOutputChangeId(proposalId);
    if (proposalId) {
      setOutputDocId(null);
      setOutputProposalId(null);
      setHasNewOutput(false);
    }
  }, []);

  /**
   * 展开右栏：用户显式点开才写回本地展开偏好（自动弹出走另一条不落偏好的路径）。
   */
  const openDocSidebar = useCallback(
    (tab?: DocSidebarTab) => {
      if (tab) changeDocSidebarTab(tab);
      setDocSidebarOpen(true);
      try {
        window.localStorage.setItem(DOC_SIDEBAR_STORAGE_KEY, "1");
      } catch {
        // 本地存储不可用只影响偏好记忆，不阻断展开。
      }
    },
    [changeDocSidebarTab],
  );

  const closeDocSidebar = useCallback(() => {
    setDocSidebarOpen(false);
    try {
      window.localStorage.setItem(DOC_SIDEBAR_STORAGE_KEY, "0");
    } catch {
      // 同上：偏好写失败不阻断收起。
    }
  }, []);

  const openMobileDocSidebar = useCallback(
    (tab?: DocSidebarTab) => {
      if (tab) changeDocSidebarTab(tab);
      setMobileDocSidebarOpen(true);
    },
    [changeDocSidebarTab],
  );
  const closeMobileDocSidebar = useCallback(() => setMobileDocSidebarOpen(false), []);

  const changeOutputAutoOpen = useCallback((enabled: boolean) => {
    setOutputAutoOpen(enabled);
    saveOutputAutoOpenPref(enabled);
  }, []);

  const outputAutoOpenRef = useRef(outputAutoOpen);
  outputAutoOpenRef.current = outputAutoOpen;

  // 窄屏判定（点「查看」/ 点击悬浮 tab 时走抽屉）；首帧按桌面处理，真实值挂载后同步。
  const isDesktop = useMediaQuery("(min-width: 1024px)", true);
  const isDesktopRef = useRef(isDesktop);
  isDesktopRef.current = isDesktop;

  // 当前会话产出一览：右栏「产出」Tab 与自动弹出检测共用同一缓存 / 读模型。
  const outputsQuery = useQuery({
    queryKey: conversationOutputsKey(activeId ?? ""),
    queryFn: ({ signal }) => fetchConversationOutputs(activeId ?? "", signal),
    enabled: Boolean(activeId),
    staleTime: 0,
  });
  const outputsDataRef = useRef(outputsQuery.data ?? []);
  outputsDataRef.current = outputsQuery.data ?? [];

  // 当前会话的待签收提案：右栏「产出 → 待签收」分组与新提案自动弹出共用。
  const proposalsQuery = useQuery({
    queryKey: conversationProposalsKey(activeId ?? ""),
    queryFn: ({ signal }) => fetchConversationProposals(activeId ?? "", signal),
    enabled: Boolean(activeId),
    staleTime: 0,
  });

  // 当前会话的已签收改动（签收时的 diff 快照）：右栏「本次改动」与改动自动弹出共用。
  const changesQuery = useQuery({
    queryKey: conversationChangesKey(activeId ?? ""),
    queryFn: ({ signal }) => fetchConversationChanges(activeId ?? "", signal),
    enabled: Boolean(activeId),
    staleTime: 0,
  });

  /**
   * 在右栏打开一条已签收改动（diff 快照）：改动自动弹出与列表点开共用。
   * 与文档 / 提案预览互斥，桌面展开常驻右栏，窄屏打开抽屉。
   */
  const openChange = useCallback((proposalId: string) => {
    changeDocSidebarTab("outputs");
    setOutputChangeId(proposalId);
    setOutputDocId(null);
    setOutputProposalId(null);
    setHasNewOutput(false);
    if (isDesktopRef.current) setDocSidebarOpen(true);
    else setMobileDocSidebarOpen(true);
  }, [changeDocSidebarTab]);

  /**
   * 在右栏「产出」打开一篇待签收提案：桌面展开常驻右栏（不回写展开偏好），
   * 窄屏打开抽屉。提案卡「在右栏查看」与新提案自动弹出都走这里。
   */
  const openProposal = useCallback((proposalId: string) => {
    changeDocSidebarTab("outputs");
    setOutputProposalId(proposalId);
    setOutputDocId(null);
    setOutputChangeId(null);
    setHasNewOutput(false);
    if (isDesktopRef.current) setDocSidebarOpen(true);
    else setMobileDocSidebarOpen(true);
  }, [changeDocSidebarTab]);

  /**
   * 新产出统一收口：去重（按会话 sessionStorage）→ 开关 → 端形态。
   * 桌面展开直接 set 状态不回写本地展开偏好；窄屏只弹提示条 + 红点，不弹抽屉。
   */
  const revealOutput = useCallback(
    (input: OutputRevealInput) => {
      const convId = activeIdRef.current;
      const docTag = input.docId.slice(0, 8);
      if (!convId) {
        logEvent(
          "chat.output_reveal",
          { docId: docTag, source: input.source, outcome: "no_conversation" },
          "debug",
        );
        return;
      }
      const convTag = convId.slice(0, 8);
      const seen = loadSeenOutputIds(convId);
      if (seen.has(input.docId)) {
        logEvent(
          "chat.output_reveal",
          { conversationId: convTag, docId: docTag, source: input.source, outcome: "deduped" },
          "debug",
        );
        return;
      }
      markOutputIdsSeen(convId, [input.docId]);

      if (!outputAutoOpenRef.current) {
        setNewOutputIds((prev) =>
          prev.includes(input.docId)
            ? prev
            : [...prev, input.docId].slice(-NEW_OUTPUT_IDS_LIMIT),
        );
        setHasNewOutput(true);
        logEvent("chat.output_reveal", {
          conversationId: convTag,
          docId: docTag,
          source: input.source,
          outcome: "disabled",
        });
        return;
      }

      if (isDesktopRef.current) {
        setNewOutputIds((prev) => prev.filter((id) => id !== input.docId));
        changeDocSidebarTab("outputs");
        setOutputDocId(input.docId);
        setOutputProposalId(null);
        setOutputChangeId(null);
        setDocSidebarOpen(true);
        logEvent("chat.output_reveal", {
          conversationId: convTag,
          docId: docTag,
          source: input.source,
          outcome: "opened",
        });
        return;
      }

      // 窄屏：提示条 + 红点，点击再打开抽屉定位到该文档。
      setNewOutputIds((prev) =>
        prev.includes(input.docId)
          ? prev
          : [...prev, input.docId].slice(-NEW_OUTPUT_IDS_LIMIT),
      );
      setHasNewOutput(true);
      logEvent("chat.output_reveal", {
        conversationId: convTag,
        docId: docTag,
        source: input.source,
        outcome: "toast",
      });

      const knownTitle =
        input.title ?? outputsDataRef.current.find((doc) => doc.id === input.docId)?.title ?? null;
      const openFromToast = () => {
        // 会话已切走时不在别的会话里打开旧产出。
        if (activeIdRef.current !== convId) return;
        changeDocSidebarTab("outputs");
        setOutputDocId(input.docId);
        setOutputProposalId(null);
        setOutputChangeId(null);
        setMobileDocSidebarOpen(true);
        setHasNewOutput(false);
        setNewOutputIds((prev) => prev.filter((id) => id !== input.docId));
      };
      const notify = (title: string | null) => {
        if (activeIdRef.current !== convId) return;
        toast(title ? `《${title}》已生成` : "新产出已生成", {
          description: "在右侧栏「产出」查看",
          action: { label: "查看", onClick: openFromToast },
        });
      };
      if (knownTitle) {
        notify(knownTitle);
      } else {
        // 任务卡触发时可能还拿不到标题：取一次文档详情，失败退回通用文案。
        void fetchDocument(input.docId)
          .then((doc) => notify(doc.title))
          .catch(() => notify(null));
      }
    },
    [changeDocSidebarTab],
  );

  // 产出一览差集检测：首次只建基线，此后出现新 docId 才提示（覆盖签收 / 整理等写入路径）。
  const outputsWatcherRef = useRef<{
    conversationId: string | null;
    known: Set<string>;
    seeded: boolean;
  }>({ conversationId: null, known: new Set<string>(), seeded: false });

  useEffect(() => {
    if (!activeId) return;
    const data = outputsQuery.data;
    const watcher = outputsWatcherRef.current;

    if (watcher.conversationId !== activeId) {
      outputsWatcherRef.current = {
        conversationId: activeId,
        known: new Set((data ?? []).map((doc) => doc.id)),
        seeded: Boolean(data),
      };
      return;
    }
    if (!data) return;
    if (!watcher.seeded) {
      // 冷启动基线：本会话已有的产出都算「已知」，不弹。
      watcher.seeded = true;
      for (const doc of data) watcher.known.add(doc.id);
      return;
    }
    const fresh = newOutputRefs(watcher.known, data);
    for (const doc of data) watcher.known.add(doc.id);
    if (fresh.length === 0) return;

    // 同一批只自动弹最新一份（列表按更新时间倒序）；其余在列表标「新」点。
    const [latest, ...rest] = fresh;
    if (rest.length > 0) {
      setNewOutputIds((prev) => {
        const next = [...prev];
        for (const doc of rest) {
          if (!next.includes(doc.id)) next.push(doc.id);
        }
        return next.slice(-NEW_OUTPUT_IDS_LIMIT);
      });
    }
    revealOutput({ docId: latest.id, source: "outputs_diff", title: latest.title });
  }, [activeId, outputsQuery.data, revealOutput]);

  // 待签收提案差集检测：任务跑完产出提案时，右栏「产出」跟着亮起来。
  // 与产出文档同一套开关 / 端形态：桌面自动展开预览，窄屏只提示条 + 红点。
  const proposalsWatcherRef = useRef<{
    conversationId: string | null;
    known: Set<string>;
    seeded: boolean;
  }>({ conversationId: null, known: new Set<string>(), seeded: false });

  useEffect(() => {
    if (!activeId) return;
    const data = proposalsQuery.data;
    const watcher = proposalsWatcherRef.current;

    if (watcher.conversationId !== activeId) {
      proposalsWatcherRef.current = {
        conversationId: activeId,
        known: new Set((data ?? []).map((proposal) => proposal.id)),
        seeded: Boolean(data),
      };
      return;
    }
    if (!data) return;
    if (!watcher.seeded) {
      watcher.seeded = true;
      for (const proposal of data) watcher.known.add(proposal.id);
      return;
    }
    const fresh = newOutputRefs(watcher.known, data);
    for (const proposal of data) watcher.known.add(proposal.id);
    if (fresh.length === 0) return;

    // 提案按创建时间正序：同一批里取最后一条（最新）自动打开。
    const latest = fresh[fresh.length - 1];
    const title =
      latest.newDoc?.title ??
      latest.merge?.title ??
      latest.edit?.title ??
      latest.docTitle ??
      "新提案";
    const convTag = activeId.slice(0, 8);
    const proposalTag = latest.id.slice(0, 8);

    if (!outputAutoOpenRef.current) {
      setHasNewOutput(true);
      logEvent("chat.output_reveal", {
        conversationId: convTag,
        docId: proposalTag,
        source: "proposal",
        outcome: "disabled",
      });
      return;
    }

    if (isDesktopRef.current) {
      openProposal(latest.id);
      logEvent("chat.output_reveal", {
        conversationId: convTag,
        docId: proposalTag,
        source: "proposal",
        outcome: "opened",
      });
      return;
    }

    setHasNewOutput(true);
    const convId = activeId;
    toast(`提案《${title}》待签收`, {
      description: "在右侧栏「产出」查看全文并签收",
      action: {
        label: "查看",
        onClick: () => {
          // 会话已切走时不在别的会话里打开旧提案。
          if (activeIdRef.current !== convId) return;
          openProposal(latest.id);
        },
      },
    });
    logEvent("chat.output_reveal", {
      conversationId: convTag,
      docId: proposalTag,
      source: "proposal",
      outcome: "toast",
    });
  }, [activeId, proposalsQuery.data, openProposal]);

  // 改动差集检测：签收「改已有文档」的提案后，右栏同样亮起并直接落在 diff 快照上。
  // 与产出 / 提案共用同一套开关与端形态：桌面自动展开，窄屏只提示条 + 红点。
  const changesWatcherRef = useRef<{
    conversationId: string | null;
    known: Set<string>;
    seeded: boolean;
  }>({ conversationId: null, known: new Set<string>(), seeded: false });

  useEffect(() => {
    if (!activeId) return;
    const data = changesQuery.data;
    const watcher = changesWatcherRef.current;

    if (watcher.conversationId !== activeId) {
      changesWatcherRef.current = {
        conversationId: activeId,
        known: new Set((data ?? []).map((change) => change.proposalId)),
        seeded: Boolean(data),
      };
      return;
    }
    if (!data) return;
    if (!watcher.seeded) {
      watcher.seeded = true;
      for (const change of data) watcher.known.add(change.proposalId);
      return;
    }

    // 一个文档一行：去重键是"最近一次改动的提案 id"，同一篇被改两次也会再亮一次。
    const fresh = data.filter((change) => !watcher.known.has(change.proposalId));
    for (const change of data) watcher.known.add(change.proposalId);
    if (fresh.length === 0) return;

    const latest = fresh[0];
    const convTag = activeId.slice(0, 8);
    const proposalTag = latest.proposalId.slice(0, 8);

    if (!outputAutoOpenRef.current) {
      setHasNewOutput(true);
      logEvent("chat.output_reveal", {
        conversationId: convTag,
        docId: proposalTag,
        source: "change_diff",
        outcome: "disabled",
      });
      return;
    }

    if (isDesktopRef.current) {
      openChange(latest.proposalId);
      logEvent("chat.output_reveal", {
        conversationId: convTag,
        docId: proposalTag,
        source: "change_diff",
        outcome: "opened",
      });
      return;
    }

    setHasNewOutput(true);
    const convId = activeId;
    toast(`《${latest.docTitle}》已更新`, {
      description: `${latest.kindLabel} · 在右侧栏「产出」查看本次改动的 diff`,
      action: {
        label: "查看改动",
        onClick: () => {
          // 会话已切走时不在别的会话里打开旧改动。
          if (activeIdRef.current !== convId) return;
          openChange(latest.proposalId);
        },
      },
    });
    logEvent("chat.output_reveal", {
      conversationId: convTag,
      docId: proposalTag,
      source: "change_diff",
      outcome: "toast",
    });
  }, [activeId, changesQuery.data, openChange]);

  const docSidebarView = useMemo<DocSidebarViewProps>(
    () => ({
      tab: docSidebarTab,
      onTabChange: changeDocSidebarTab,
      outputDocId,
      onOutputDocChange: changeOutputDocId,
      outputProposalId,
      onOutputProposalChange: changeOutputProposalId,
      outputChangeId,
      onOutputChangeChange: changeOutputChangeId,
      hasNewOutput,
      newOutputIds,
      outputAutoOpen,
      onOutputAutoOpenChange: changeOutputAutoOpen,
    }),
    [
      docSidebarTab,
      changeDocSidebarTab,
      outputDocId,
      changeOutputDocId,
      outputProposalId,
      changeOutputProposalId,
      outputChangeId,
      changeOutputChangeId,
      hasNewOutput,
      newOutputIds,
      outputAutoOpen,
      changeOutputAutoOpen,
    ],
  );

  const value = useMemo<ChatWorkspaceValue>(
    () => ({
      sidebarOpen,
      toggleSidebar,
      openMobileSidebar,
      docSidebarOpen,
      openDocSidebar,
      closeDocSidebar,
      openMobileDocSidebar,
      docSidebarView,
      revealOutput,
      openProposal,
      setActiveConversationId: setReportedId,
      setPending,
      conversationSources,
      setConversationSources,
    }),
    [
      sidebarOpen,
      toggleSidebar,
      openMobileSidebar,
      docSidebarOpen,
      openDocSidebar,
      closeDocSidebar,
      openMobileDocSidebar,
      docSidebarView,
      revealOutput,
      openProposal,
      conversationSources,
    ],
  );

  return (
    <ChatWorkspaceContext.Provider value={value}>
      <div className="flex h-full min-h-0">
        <ChatSidebar
          open={sidebarOpen}
          mobileOpen={mobileSidebarOpen}
          activeId={activeId}
          pending={pending}
          onCloseMobile={closeMobileSidebar}
        />

        {/* Qoder 式圆角主面板：中间对话区与右侧文档栏共用一张圆角卡片，
            四周留出少量画布边距，两区之间只用卡片内部细线分隔。 */}
        <div className="flex min-w-0 flex-1 p-1.5 sm:p-2">
          <div className="flex min-w-0 flex-1 overflow-hidden rounded-2xl border border-foreground/[0.08] bg-card shadow-panel">
            <div className="relative flex min-w-0 flex-1 flex-col">{children}</div>

            <ChatDocSidebar
              open={docSidebarOpen}
              mobileOpen={mobileDocSidebarOpen}
              conversationId={activeId}
              sources={conversationSources}
              view={docSidebarView}
              onCloseMobile={closeMobileDocSidebar}
              onCollapse={closeDocSidebar}
            />
          </div>
        </div>
      </div>
    </ChatWorkspaceContext.Provider>
  );
}
