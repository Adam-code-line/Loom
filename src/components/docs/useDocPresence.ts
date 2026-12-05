"use client";

import { useEffect, useState } from "react";

import type { PresenceMember } from "@/lib/documents/presence";

/**
 * 文档在线状态订阅（C3）。
 *
 * - SSE 断线由 EventSource 负责"重连语义"，但我们**手动退避 5s**：
 *   403/404 时 EventSource 默认会无限快速重连，日志与连接数都会很难看；
 * - 页面隐藏时关闭连接（降低后台标签的请求），回到前台立即重连；
 * - editing 是"输入活动"的去抖结果：为 true 时每 8s 续一次声明，
 *   停止输入/失焦由调用方把 editing 置 false（服务端 15s 也会自然过期）。
 */
export function useDocPresence({
  docId,
  enabled,
  editing,
}: {
  docId: string;
  enabled: boolean;
  editing: boolean;
}): { others: PresenceMember[]; connected: boolean } {
  const [others, setOthers] = useState<PresenceMember[]>([]);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!enabled || typeof window === "undefined" || typeof EventSource === "undefined") return;

    let source: EventSource | null = null;
    let retryTimer: number | undefined;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      source = new EventSource(`/api/documents/${docId}/presence`);
      source.onopen = () => setConnected(true);
      source.addEventListener("presence", (event) => {
        try {
          const payload = JSON.parse((event as MessageEvent).data) as {
            members: PresenceMember[];
            selfId: string;
          };
          setOthers(payload.members.filter((member) => member.userId !== payload.selfId));
          setConnected(true);
        } catch {
          // 坏帧（代理截断等）忽略，下一帧会覆盖状态。
        }
      });
      source.onerror = () => {
        setConnected(false);
        source?.close();
        source = null;
        if (!disposed) retryTimer = window.setTimeout(connect, 5_000);
      };
    };

    connect();

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        source?.close();
        source = null;
        setConnected(false);
      } else if (!source) {
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      if (retryTimer) window.clearTimeout(retryTimer);
      source?.close();
      setOthers([]);
      setConnected(false);
    };
  }, [docId, enabled]);

  useEffect(() => {
    if (!enabled) return;
    const url = `/api/documents/${docId}/presence`;
    const post = (value: boolean, keepalive = false) => {
      void fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ editing: value }),
        keepalive,
      }).catch(() => {
        // 在线状态是增强：报错不打扰用户，下一次心跳/操作会重试。
      });
    };

    let timer: number | undefined;
    if (editing) {
      post(true);
      timer = window.setInterval(() => post(true), 8_000);
    } else {
      post(false);
    }
    return () => {
      if (timer) window.clearInterval(timer);
    };
  }, [docId, enabled, editing]);

  // 关页面 / 切走标签时尽力撤销"正在编辑"（sendBeacon 在卸载后仍能发出）。
  useEffect(() => {
    if (!enabled || typeof navigator === "undefined") return;
    const url = `/api/documents/${docId}/presence`;
    const leave = () => {
      if (typeof navigator.sendBeacon !== "function") return;
      const body = new Blob([JSON.stringify({ editing: false })], {
        type: "application/json",
      });
      navigator.sendBeacon(url, body);
    };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [docId, enabled]);

  return { others, connected };
}
