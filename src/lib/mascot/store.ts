"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import {
  IDLE_SLEEP_MS,
  SETTLE_MS,
  pulseActionFor,
  transition,
  type MascotEvent,
  type MascotPulseAction,
} from "./machine";
import type { MascotSize, MascotState } from "./sprite";

/**
 * 鲁姆的客户端 store（方案 §3 / §7，zustand 三条规矩）。
 *
 * 1. **服务端数据不进 zustand**：这里只有"当前状态 + 本地偏好"（位置 / 专注 /
 *    隐藏），状态是纯瞬时 UI 态，不落库也不上服务端；
 * 2. **persist 配 skipHydration**：P0 由 MascotDock 挂载后手动 rehydrate，
 *    服务端渲染期间不碰 localStorage（SSR 会污染模块级单例）；宠物不是内容区，
 *    首帧位置用 CSS 默认值即可，不需要内联防闪烁脚本；
 * 3. **partialize 只持久化偏好**，状态永远从 idle 开始——刷新页面不会残留
 *    "上次在结茧"的快照。
 *
 * 定时器放在模块作用域而不是组件里：状态机是全局单例，App Router 内导航
 * 不重载模块，计时不能被组件卸载打断。
 */

interface MascotStore {
  status: MascotState;
  /** null = 用 CSS 默认位置（右下角）。 */
  position: { x: number; y: number } | null;
  focusMode: boolean;
  hidden: boolean;
  /** 交互优化 I3：尺寸档位（auto = 窄屏 72 / 其余 96）与三个动效开关。 */
  size: MascotSize;
  followPointer: boolean;
  blink: boolean;
  pulses: boolean;
  /**
   * 块感知脉冲（P2，方案 §3.1）：流式期间每定型一个块 → dock 播一段
   * 一次性动画（stitch 抖一针 / peek 歪头看视觉块 / count 表格数数）。
   * 独立于状态机——不改状态、不重排定时器，dock 消费后自行清零；
   * seq 让"同 kind 连续两个块"也能触发第二次动画。
   */
  pulse: { seq: number; action: MascotPulseAction; kind: string } | null;
  send: (event: MascotEvent) => void;
  blockSettled: (kind: string) => void;
  setPosition: (position: { x: number; y: number } | null) => void;
  setFocusMode: (value: boolean) => void;
  setHidden: (value: boolean) => void;
  setSize: (value: MascotSize) => void;
  setFollowPointer: (value: boolean) => void;
  setBlink: (value: boolean) => void;
  setPulses: (value: boolean) => void;
}

let pulseSeq = 0;

let settleTimer: ReturnType<typeof setTimeout> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearSettleTimer() {
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = null;
}

function clearIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

export const useMascotStore = create<MascotStore>()(
  persist(
    (set, get) => ({
      status: "idle",
      position: null,
      focusMode: false,
      hidden: false,
      size: "auto",
      followPointer: true,
      blink: true,
      pulses: true,
      pulse: null,

      send: (event) => {
        const next = transition(get().status, event);
        if (next !== get().status) set({ status: next });

        // 表演结束定时：每次事件都重排，只认"当前状态"的回落时长。
        clearSettleTimer();
        const ms = SETTLE_MS[next];
        if (ms) {
          settleTimer = setTimeout(() => {
            settleTimer = null;
            get().send("SETTLE");
          }, ms);
        }

        // 空闲计时：任何一次交互都把十分钟重新起算（IDLE_TIMEOUT 自己除外）。
        clearIdleTimer();
        if (event !== "IDLE_TIMEOUT" && event !== "SETTLE") {
          idleTimer = setTimeout(() => {
            idleTimer = null;
            get().send("IDLE_TIMEOUT");
          }, IDLE_SLEEP_MS);
        }
      },

      blockSettled: (kind) => {
        pulseSeq += 1;
        set({ pulse: { seq: pulseSeq, action: pulseActionFor(kind), kind } });
      },

      setPosition: (position) => set({ position }),
      setFocusMode: (focusMode) => set({ focusMode }),
      setHidden: (hidden) => set({ hidden }),
      setSize: (size) => set({ size }),
      setFollowPointer: (followPointer) => set({ followPointer }),
      setBlink: (blink) => set({ blink }),
      setPulses: (pulses) => set({ pulses }),
    }),
    {
      name: "loom-mascot",
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
      partialize: (s) => ({
        position: s.position,
        focusMode: s.focusMode,
        hidden: s.hidden,
        size: s.size,
        followPointer: s.followPointer,
        blink: s.blink,
        pulses: s.pulses,
      }),
    },
  ),
);

/**
 * 非 React 调用点（「存为文档」按钮、发布菜单等）用的事件入口。
 * 走 getState() 而不是 hook，避免在事件回调里造订阅。
 */
export function mascotSend(event: MascotEvent): void {
  useMascotStore.getState().send(event);
}
