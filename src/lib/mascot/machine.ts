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
  | "SETTLE"
  /**
   * 整理仪式感（智库可感知方案 阶段三 E）：鲁姆参与劳动——wiki_upsert
   * 执行期切到编织（专注劳动的既有形态，不加新状态/新动画），完成回落
   * 庆祝（落库成功与 DOC_SAVED 同级别的庆祝时刻）。
   */
  | "WIKI_INGEST_START"
  | "WIKI_INGEST_DONE";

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
    WIKI_INGEST_START: "weaving",
    WIKI_INGEST_DONE: "celebrating",
  },
  thinking: {
    STREAM_PROGRESS: "weaving",
    STREAM_DONE: "idle",
    STREAM_ERROR: "error",
    CONFLICT: "error",
    DOC_SAVED: "celebrating",
    PUBLISH_OK: "celebrating",
    IDLE_TIMEOUT: "sleeping",
    WIKI_INGEST_START: "weaving",
    WIKI_INGEST_DONE: "celebrating",
  },
  weaving: {
    CHAT_START: "thinking",
    STREAM_DONE: "idle",
    STREAM_ERROR: "error",
    CONFLICT: "error",
    DOC_SAVED: "celebrating",
    PUBLISH_OK: "celebrating",
    WIKI_INGEST_DONE: "celebrating",
  },
  celebrating: {
    SETTLE: "idle",
    // WAKE 不打断结茧：用户点完「存为文档」还会继续点别处，庆祝该演满 3s。
    CHAT_START: "thinking",
    STREAM_PROGRESS: "weaving",
    STREAM_DONE: "idle",
    STREAM_ERROR: "error",
    IDLE_TIMEOUT: "sleeping",
    WIKI_INGEST_START: "weaving",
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
    // 整理是后台劳动：睡着也能被叫起来干活（干完 WIKI_INGEST_DONE 回庆祝）。
    WIKI_INGEST_START: "weaving",
    WIKI_INGEST_DONE: "celebrating",
  },
  listening: {
    INPUT_BLUR: "idle",
    CHAT_START: "thinking",
    STREAM_PROGRESS: "weaving",
    STREAM_DONE: "idle",
    STREAM_ERROR: "error",
    CONFLICT: "error",
    IDLE_TIMEOUT: "sleeping",
    WIKI_INGEST_START: "weaving",
    WIKI_INGEST_DONE: "celebrating",
  },
};

/** 表演完自动回落的时长（方案 §3.2：error 5s、celebrating 3s）。 */
export const SETTLE_MS: Partial<Record<MascotState, number>> = {
  celebrating: 3000,
  error: 5000,
};

/* ── P2：块感知脉冲 ────────────────────────────────────────────────────
 * 脉冲是独立于状态机的视觉通道：块定型不改变状态（流式中本来就在
 * weaving），只让鲁姆"抖一针"。歪头/数数是给视觉块的特殊针脚——
 * 这是"鲁姆能看见对话渲染了什么块"的差异化落点（方案 §3.1）。 */

export type MascotPulseAction = "stitch" | "peek" | "count";

/**
 * 值得歪头看一眼的视觉块（图表歪头，方案 §5 P2）。
 * 交互优化 I2 补齐 whiteboard / component / form：它们都是"看得见的东西"。
 */
export const PEEK_KINDS: readonly string[] = [
  "chart",
  "canvas",
  "scene3d",
  "whiteboard",
  "component",
  "form",
];
/** 表格走"数数"的左右扫视。 */
export const COUNT_KINDS: readonly string[] = ["table"];

/** 块 kind → 脉冲动作（纯函数，随转移表一起进回归）。 */
export function pulseActionFor(kind: string): MascotPulseAction {
  if (PEEK_KINDS.includes(kind)) return "peek";
  if (COUNT_KINDS.includes(kind)) return "count";
  return "stitch";
}

/** 十分钟无交互就睡（方案 §3.1）。 */
export const IDLE_SLEEP_MS = 10 * 60 * 1000;

export function transition(state: MascotState, event: MascotEvent): MascotState {
  return TABLE[state][event] ?? state;
}
