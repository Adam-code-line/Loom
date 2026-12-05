"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { Doc } from "@/lib/documents/types";

/**
 * 文档的写状态（防抖保存 + 冲突）。
 *
 * 模式是**先改内存、再异步落库**，输入框不等网络。
 * 差别在载荷：这里提交的是**整份 content**（事实来源），服务端据此重算 blocks。
 *
 * 五个必须自己处理、不能交给"下次再说"的点：
 *
 *  1. **baseUpdatedAt 每次保存后要更新**。乐观锁比对的就是它；忘了更新，
 *     第二次保存必然 409，用户会以为"这功能坏了"。
 *  2. **保存期间又改了**：请求发出后内容可能继续变。这里用 `contentRef` 存最新值，
 *     回来发现不一致就再排一次——不能只依赖"下次按键触发"，否则最后一次改动会丢。
 *  3. **卸载前 flush**：400ms 窗口内跳转/关标签页会把最后几个字留在内存里。
 *     卸载时清定时器并无条件补一次保存（fetch 带 keepalive）。
 *  4. **失败先退避重试再报错**（编辑器升级方案 P0）：网络抖动不该立刻吓用户，
 *     指数退避最多 3 次，仍失败才亮 error。
 *  5. **多标签页同开一篇要提前说**（方案 §5.3）：保存成功走 BroadcastChannel
 *     广播，对端听到轻提示"另一标签页刚保存过"——在 409 冲突发生**之前**预警。
 *     冲突三选逻辑不变。
 */

/** 防抖窗口：停止输入约半秒后落库。 */
const SAVE_DELAY_MS = 400;

export type SaveStatus = "idle" | "saving" | "saved" | "error" | "conflict";

export interface DocumentEditorState {
  content: string;
  status: SaveStatus;
  error: string | null;
  /** 服务端认可的最新 `updatedAt`：回滚 / 历史要比对它。 */
  updatedAt: number;
  /** 冲突时服务端的那一份（给"以服务端为准"用）；没有冲突时为 null。 */
  conflictDoc: Doc | null;
  /** 写入新内容并排一次保存。 */
  update: (next: string) => void;
  /** 直接替换内容且**不触发保存**（回滚之后用：服务端已经写好了）。 */
  reset: (next: string, nextUpdatedAt: number) => void;
  /** 立刻保存（跳转/发布前用）。 */
  flush: () => void;
  /** 冲突后接受服务端版本，丢弃本地改动。 */
  takeServer: () => void;
  /** 冲突后坚持用本地版本覆盖服务端（把服务端的 updatedAt 当作新 base 再存一次）。 */
  overwrite: () => void;
  /** 冲突时逐块采纳服务端后的合并内容：以服务端版本为 base 覆盖保存（C4）。 */
  mergeFromServer: (next: string) => void;
  /** 最近一次保存成功的时间戳（"已保存 · 刚刚"用）；还没有成功过为 null。 */
  savedAt: number | null;
  /** 另一标签页保存这篇文档的时间戳（多标签页预警用）；近期没有为 null。 */
  peerSavedAt: number | null;
  /** 内存里有尚未落库的改动（回滚前要明确提示"会丢失"）。 */
  dirty: boolean;
}

export function useDocumentEditor({
  docId,
  initialContent,
  initialUpdatedAt,
}: {
  docId: string;
  initialContent: string;
  initialUpdatedAt: number;
}): DocumentEditorState {
  const [content, setContent] = useState(initialContent);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [conflictDoc, setConflictDoc] = useState<Doc | null>(null);
  const [updatedAt, setUpdatedAt] = useState(initialUpdatedAt);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [peerSavedAt, setPeerSavedAt] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);

  const contentRef = useRef(initialContent);
  /** 最后成功落库的内容：与它相同就不必发请求（重复保存 = 白写一次库）。 */
  const savedRef = useRef(initialContent);
  const baseRef = useRef(initialUpdatedAt);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 保存失败自动重试（退避）：最多 3 次，仍失败才亮 error。 */
  const retryRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);
  const channelRef = useRef<{ ch: BroadcastChannel; tabId: string } | null>(null);

  const save = useCallback(async (): Promise<void> => {
    const next = contentRef.current;
    if (next === savedRef.current) {
      setDirty(false);
      return;
    }

    setStatus("saving");
    try {
      const res = await fetch(`/api/documents/${docId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: next, baseUpdatedAt: baseRef.current }),
        keepalive: true,
      });

      if (res.status === 409) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          document?: Doc;
        };
        if (unmountedRef.current) return;
        // 冲突要人裁决，不进重试循环。
        setStatus("conflict");
        setError(data.error ?? "这份文档在别处改过了");
        setConflictDoc(data.document ?? null);
        return;
      }

      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} ${detail.slice(0, 160)}`);
      }

      const data = (await res.json()) as { document?: Doc };
      if (data.document) {
        baseRef.current = data.document.updatedAt;
        setUpdatedAt(data.document.updatedAt);
      }
      savedRef.current = next;
      retryRef.current = 0;
      setSavedAt(Date.now());
      // 请求飞在路上时用户又改了：保存完成不等于"干净"。
      setDirty(contentRef.current !== next);
      const channel = channelRef.current;
      if (channel) channel.ch.postMessage({ docId, tabId: channel.tabId });
      if (unmountedRef.current) return;
      setStatus("saved");
      setError(null);
      setConflictDoc(null);

      // 请求飞在路上时用户又改了：立刻再排一次，否则这次改动要等下一次按键才落库。
      if (contentRef.current !== next) schedule();
    } catch (e) {
      if (unmountedRef.current) return;
      // 网络抖动不该立刻吓用户：指数退避重试，仍失败才亮 error。
      // 只在内容没再变时重试——变了的话 update() 已另行安排保存，别重复发。
      if (retryRef.current < 3 && contentRef.current === next) {
        retryRef.current += 1;
        retryTimerRef.current = setTimeout(
          () => {
            retryTimerRef.current = null;
            void save();
          },
          800 * 2 ** retryRef.current,
        );
        return;
      }
      setStatus("error");
      setError(e instanceof Error ? e.message : String(e));
    }
    // schedule 在下面定义（函数声明提升），这里只依赖 docId。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  const schedule = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void save();
    }, SAVE_DELAY_MS);
  }, [save]);

  const update = useCallback(
    (next: string) => {
      contentRef.current = next;
      setContent(next);
      setDirty(next !== savedRef.current);
      // 改动一旦发生，旧错误/旧冲突提示就不再准确：清掉，避免"改了却还显示冲突"。
      setStatus("idle");
      setError(null);
      // 改动发生 = 会有新保存，挂着的老重试定时器作废（否则可能重复发）。
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      schedule();
    },
    [schedule],
  );

  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    void save();
  }, [save]);

  const takeServer = useCallback(() => {
    const doc = conflictDoc;
    if (!doc) return;
    contentRef.current = doc.content;
    savedRef.current = doc.content;
    baseRef.current = doc.updatedAt;
    setContent(doc.content);
    setUpdatedAt(doc.updatedAt);
    setConflictDoc(null);
    setStatus("saved");
    setError(null);
    setDirty(false);
  }, [conflictDoc]);

  const reset = useCallback((next: string, nextUpdatedAt: number) => {
    // 服务端已经写好了（回滚），这里只对齐内存：不排保存，否则会把刚回滚的内容再写一遍。
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    contentRef.current = next;
    savedRef.current = next;
    baseRef.current = nextUpdatedAt;
    setContent(next);
    setUpdatedAt(nextUpdatedAt);
    setStatus("saved");
    setError(null);
    setConflictDoc(null);
    setDirty(false);
  }, []);

  const overwrite = useCallback(() => {
    const doc = conflictDoc;
    if (!doc) return;
    // 只把 base 对齐到服务端那一版，内容仍用本地的：这就是"确认覆盖"的语义。
    baseRef.current = doc.updatedAt;
    setConflictDoc(null);
    setError(null);
    void save();
  }, [conflictDoc, save]);

  /**
   * 逐块采纳（C4）：合并结果里既有我的块、也有服务端的块。
   *
   * 与"用我的覆盖"同一语义——最终以我方内容落库——区别只是内容先在本地
   * 拼好；base 仍对齐到 409 时拿到的服务端版本，避免合并后再次撞版本。
   */
  const mergeFromServer = useCallback(
    (next: string) => {
      const doc = conflictDoc;
      if (!doc) return;
      contentRef.current = next;
      setContent(next);
      setDirty(next !== savedRef.current);
      baseRef.current = doc.updatedAt;
      setConflictDoc(null);
      setError(null);
      setStatus("idle");
      void save();
    },
    [conflictDoc, save],
  );

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      // 卸载前把 400ms 窗口里的改动补发一次：SPA 内跳转常发生在这半秒里。
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      if (contentRef.current !== savedRef.current) void save();
    };
  }, [save]);

  // 多标签页同开一篇：任何一边保存成功就广播，另一边听到后轻提示。
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return; // 老环境优雅降级
    const tabId = Math.random().toString(36).slice(2);
    const ch = new BroadcastChannel("loom-doc");
    ch.onmessage = (event: MessageEvent) => {
      const data = event.data as { docId?: string; tabId?: string } | null;
      if (data?.docId === docId && data?.tabId !== tabId) setPeerSavedAt(Date.now());
    };
    channelRef.current = { ch, tabId };
    return () => {
      ch.close();
      channelRef.current = null;
    };
  }, [docId]);

  // 关标签页/刷新时也会丢掉窗口内的改动，给浏览器一个提示（用户可以选择留下）。
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (contentRef.current === savedRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  return {
    content,
    status,
    error,
    updatedAt,
    conflictDoc,
    update,
    reset,
    flush,
    takeServer,
    overwrite,
    mergeFromServer,
    savedAt,
    peerSavedAt,
    dirty,
  };
}
