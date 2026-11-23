import type { MascotState } from "./sprite";

/**
 * 鲁姆的状态机（方案 §3.1）——**纯函数**，是 Web 与将来硬件端共用的协议。
 *
 * 规矩：
 *   - 不认识的组合一律保持当前状态（状态机永不抛错，宠物不会因一个野事件消失）；
 *   - `SETTLE` 是定时器发的"表演结束"信号，只有 celebrating / error 会回落；
 *   - `WAKE` 由点击 / 键盘等用户活动发出，顺带重置空闲计时（见 store.ts）。
 */

export type MascotEvent =
  | "CHAT_START"
  | "STATUS_FRAME"
  | "STREAM_PROGRESS"
  | "STREAM_DONE"
  | "STREAM_ERROR"
  | "DOC_SAVED"
  | "PUBLISH_OK"
  | "CONFLICT"
  | "INPUT_FOCUS"
  | "INPUT_BLUR"
  | "WAKE"
  | "IDLE_TIMEOUT"
  | "SETTLE";

/** 每个状态只列**会改变状态**的事件；其余事件保持原状。 */
const TABLE: Record<MascotState, Partial<Record<MascotEvent, MascotState>>> = {
  idle: {
    CHAT_START: "thinking",
    STATUS_FRAME: "thinking",
    STREAM_PROGRESS: "weaving",
    DOC_SAVED: "celebrating",
    PUBLISH_OK: "celebrating",
    CONFLICT: "error",
    STREAM_ERROR: "error",
    INPUT_FOCUS: "listening",
    IDLE_TIMEOUT: "sleeping",
  },
  thinking: {
    STREAM_PROGRESS: "weaving",
    STREAM_DONE: "idle",
    STREAM_ERROR: "error",
    CONFLICT: "error",
    DOC_SAVED: "celebrating",
    PUBLISH_OK: "celebrating",
    IDLE_TIMEOUT: "sleeping",
  },
  weaving: {
    CHAT_START: "thinking",
    STREAM_DONE: "idle",
    STREAM_ERROR: "error",
    CONFLICT: "error",
    DOC_SAVED: "celebrating",
    PUBLISH_OK: "celebrating",
  },
  celebrating: {
    SETTLE: "idle",
    // WAKE 不打断结茧：用户点完「存为文档」还会继续点别处，庆祝该演满 3s。
    CHAT_START: "thinking",
    STREAM_PROGRESS: "weaving",
    STREAM_DONE: "idle",
    STREAM_ERROR: "error",
    IDLE_TIMEOUT: "sleeping",
  },
  error: {
    SETTLE: "idle",
    // 断丝提示同样演满 5s，Wake 只负责唤醒 sleeping。
    STREAM_DONE: "idle",
    CHAT_START: "thinking",
    STREAM_PROGRESS: "weaving",
    DOC_SAVED: "celebrating",
    IDLE_TIMEOUT: "sleeping",
  },
  sleeping: {
    WAKE: "idle",
    CHAT_START: "thinking",
    STREAM_PROGRESS: "weaving",
    DOC_SAVED: "celebrating",
    INPUT_FOCUS: "listening",
  },
  listening: {
    INPUT_BLUR: "idle",
    CHAT_START: "thinking",
    STREAM_PROGRESS: "weaving",
    STREAM_DONE: "idle",
    STREAM_ERROR: "error",
    CONFLICT: "error",
    IDLE_TIMEOUT: "sleeping",
  },
};

/** 表演完自动回落的时长（方案 §3.2：error 5s、celebrating 3s）。 */
export const SETTLE_MS: Partial<Record<MascotState, number>> = {
  celebrating: 3000,
  error: 5000,
};

/** 十分钟无交互就睡（方案 §3.1）。 */
export const IDLE_SLEEP_MS = 10 * 60 * 1000;

export function transition(state: MascotState, event: MascotEvent): MascotState {
  return TABLE[state][event] ?? state;
}
