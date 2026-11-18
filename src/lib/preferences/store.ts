"use client";

import { useEffect } from "react";
import { create } from "zustand";

/**
 * 偏好的客户端快照 store（zustand 首秀，块个性化定制方案 §12.4）。
 *
 * 三条规矩（写在这里防止后来人破坏）：
 *
 * 1. **服务端数据不进 zustand 的源头位**——`UserPref` 表是 source of truth，
 *    登录后 `hydratePreferences()` 从 GET /api/prefs 拉一次写进这里；
 *    这里只是渲染合并（`applyBlockDefaults`，期④落点）要用的**已解析快照**。
 *    偏好不是"每次渲染都读的服务端列表"，所以不走 react-query 缓存而是
 *    进 store——订阅者（每个块渲染器）需要 selector 级订阅。
 * 2. **不用 persist 中间件**：首帧防闪烁只有主题需要，主题真相在
 *    localStorage + DOM class（`lib/theme/mode.ts`，AGENTS §6.1）——
 *    不要在这里为主题再存一份，造成两处真相。块偏好服务端 hydrate
 *    之前宁可短暂用内置默认，也不在 localStorage 留第二份。
 * 3. 写路径：本地先改（乐观）→ PUT /api/prefs/[scope]，失败回滚 + 交由
 *    调用方 toast。偏好在同页多处消费（块渲染器），本地先改能让"设为
 *    默认"即时反映到下一个渲染的块，不等网络。
 *
 * 消费姿势：`const chart = usePref("block:chart")`——zustand selector，
 * 只有该 scope 变化的订阅者重渲染。
 */

/** scope 常量：与 server.ts 的白名单一致。 */
export const APPEARANCE_SCOPE = "appearance";
export const blockPrefScope = (kind: string) => `block:${kind}`;

interface PrefsState {
  /** hydrate 完成？完成前块渲染器应走内置默认（宁可短暂默认，不留第二份真相）。 */
  loaded: boolean;
  /** 分享页冻结门（§6 期⑤）：快照冻结的作者偏好已注入后，不再从 /api/prefs
   *  拉取——登录访客自己的偏好不能覆盖"链接冻结的那一刻"。 */
  frozen: boolean;
  /** scope → 偏好体（JSON.parse 后的对象）。 */
  prefs: Record<string, Record<string, unknown>>;
  /** 正在进行的 PUT（scope → promise），供排重：同一 scope 连续写只发最后一份？ */
  pending: Record<string, boolean>;
  hydrate: () => Promise<void>;
  /** 分享页注入冻结偏好（与 hydrate 互斥，frozen 优先）。 */
  freeze: (prefs: Record<string, Record<string, unknown>>) => void;
  /**
   * 离开分享页时解除冻结（FrozenPrefsSync 卸载时调）。**必须配对**：
   * store 是模块级单例，App Router 内导航不重载模块——只 freeze 不解冻，
   * 用户从分享页回到自己的页面后 hydrate 会被永久拦死，自己的偏好再也
   * 拉不进来（整个应用"被冻结"的故障，2026-11-18 修复）。
   */
  unfreeze: () => void;
  setPref: (scope: string, value: Record<string, unknown>) => Promise<void>;
  clearPref: (scope: string) => Promise<void>;
}

export const usePrefsStore = create<PrefsState>()((set, get) => ({
  loaded: false,
  frozen: false,
  prefs: {},
  pending: {},

  hydrate: async () => {
    // 冻结门：分享页已经用快照里的作者偏好，访客的 /api/prefs 不能再盖上来。
    if (get().frozen || get().loaded) return;
    try {
      const res = await fetch("/api/prefs");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { prefs: Record<string, Record<string, unknown>> };
      set({ prefs: data.prefs ?? {}, loaded: true });
    } catch {
      // 拉取失败：宁可整期走内置默认，也不给半份——loaded 置 true 防止
      // 每个消费点各自重试打爆接口。
      set({ loaded: true });
    }
  },

  /** 分享页挂载时注入快照冻结的作者偏好（§6）。只在客户端 effect 里调——
   *  服务端渲染期间 setState 会污染模块级单例（跨请求串偏好），见规矩①。 */
  freeze: (prefs) => set({ prefs, frozen: true, loaded: true }),

  /** 回自己的页面：清掉冻结态，hydrate 通路恢复（重置成"未加载"）。 */
  unfreeze: () => set({ prefs: {}, frozen: false, loaded: false }),

  setPref: async (scope, value) => {
    const before = get().prefs;
    // 乐观更新：本页所有消费该 scope 的块立即换装。
    set({ prefs: { ...before, [scope]: value }, pending: { ...get().pending, [scope]: true } });
    try {
      const res = await fetch(`/api/prefs/${encodeURIComponent(scope)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ json: value }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      // 失败回滚到写前值（写前值就是最近一次已知的服务端状态）。
      set({ prefs: before });
    } finally {
      set({ pending: { ...get().pending, [scope]: false } });
    }
  },

  clearPref: async (scope) => {
    const before = get().prefs;
    const next = { ...before };
    delete next[scope];
    set({ prefs: next, pending: { ...get().pending, [scope]: true } });
    try {
      const res = await fetch(`/api/prefs/${encodeURIComponent(scope)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch {
      set({ prefs: before });
    } finally {
      set({ pending: { ...get().pending, [scope]: false } });
    }
  },
}));

/** 消费入口：selector 订阅单个 scope，其它偏好变化不重渲染本组件。 */
export function usePref(scope: string): Record<string, unknown> | undefined {
  return usePrefsStore((s) => s.prefs[scope]);
}

/**
 * 登录后 hydrate 一次（幂等）；放 useSyncExternalStore 外面跑，失败静默降级。
 *
 * 订阅 `frozen / loaded` 而不是只依赖 `enabled`：从分享页回到应用内页面时
 * FrozenPrefsSync 的卸载清理会 unfreeze（loaded 归 false），本钩子要能
 * **重新触发** hydrate——否则用户自己的偏好永远拉不回来（正是 2026-11-18
 * "文档页被冻结"故障的第二半）。hydrate 自身幂等，重复触发无害。
 */
export function useHydratePreferences(enabled: boolean): void {
  const frozen = usePrefsStore((s) => s.frozen);
  const loaded = usePrefsStore((s) => s.loaded);
  useEffect(() => {
    if (enabled && !frozen && !loaded) void usePrefsStore.getState().hydrate();
  }, [enabled, frozen, loaded]);
}
