/**
 * 鲁姆（虚拟形象 P0）回归。
 *
 * 锁三件事：状态机转移表（方案 §3.1）、七态素材齐备且规格统一（§2.3）、
 * 色板出处仍是 tokens.ts（§2.2 与 AGENTS 第 2 条硬规矩）。
 * 不测 React 组件：渲染器没有纯函数契约可断言，靠起服务肉眼看。
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { BRAND_HEX, BRAND_HSL, NEUTRAL_HEX } from "@/lib/theme/tokens";
import {
  IDLE_SLEEP_MS,
  pulseActionFor,
  SETTLE_MS,
  transition,
  type MascotEvent,
} from "@/lib/mascot/machine";

// 垫一个最小 localStorage 再动态导入 store：zustand persist 只有拿到存储
// 才挂 `.persist` API（node 环境没有全局 localStorage，不垫则 API 缺失）。
// 存根是 no-op，不会真的写盘；浏览器里是 localStorage 真实现。
(globalThis as { localStorage?: unknown }).localStorage ??= {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};
const { useMascotStore } = await import("@/lib/mascot/store");
import {
  ART_PALETTE_SOURCE,
  ART_SILK_HUE,
  ASSET_SIZE,
  mascotSilkFilter,
  MASCOT_STATES,
  STATE_ANIM,
  STATE_ART,
} from "@/lib/mascot/sprite";

import { check } from "./_harness";

const root = fileURLToPath(new URL("..", import.meta.url));
const assetPath = (name: string) => `${root}/public/mascot/${name}.png`;

/** 走一遍事件序列，返回最终状态。 */
function run(start: (typeof MASCOT_STATES)[number], events: MascotEvent[]) {
  return events.reduce((state, event) => transition(state, event), start);
}

/* ── 状态机：一轮正常对话 ────────────────────────────────────────────── */

check(
  "正常一轮：idle → thinking → weaving → idle",
  run("idle", ["CHAT_START", "STREAM_PROGRESS", "STREAM_DONE"]) === "idle" &&
    transition("idle", "CHAT_START") === "thinking" &&
    transition("thinking", "STREAM_PROGRESS") === "weaving",
);

check(
  "服务端 status 帧维持 thinking，不把宠物踢回 idle",
  transition("thinking", "STATUS_FRAME") === "thinking" &&
    transition("idle", "STATUS_FRAME") === "thinking",
);

/* ── 状态机：失败与沉淀 ──────────────────────────────────────────────── */

check(
  "流失败 / 409 冲突都进 error，且 SETTLE 后回落 idle",
  transition("weaving", "STREAM_ERROR") === "error" &&
    transition("thinking", "CONFLICT") === "error" &&
    transition("idle", "CONFLICT") === "error" &&
    transition("error", "SETTLE") === "idle",
);

check(
  "存为文档 / 发布成功进 celebrating，3s 后回落",
  transition("idle", "DOC_SAVED") === "celebrating" &&
    transition("weaving", "DOC_SAVED") === "celebrating" &&
    transition("idle", "PUBLISH_OK") === "celebrating" &&
    transition("celebrating", "SETTLE") === "idle" &&
    SETTLE_MS.celebrating === 3000,
);

check(
  "庆祝不被用户点击（WAKE）打断，但新一轮对话能抢回 thinking",
  transition("celebrating", "WAKE") === "celebrating" &&
    transition("celebrating", "CHAT_START") === "thinking",
);

check(
  "断丝演满 5s，不被 WAKE 打断",
  transition("error", "WAKE") === "error" && SETTLE_MS.error === 5000,
);

/* ── 状态机：睡觉 / 聆听 / 未知事件 ──────────────────────────────────── */

check(
  "十分钟无操作睡着，WAKE 或新对话唤醒",
  IDLE_SLEEP_MS === 10 * 60 * 1000 &&
    transition("idle", "IDLE_TIMEOUT") === "sleeping" &&
    transition("sleeping", "WAKE") === "idle" &&
    transition("sleeping", "CHAT_START") === "thinking",
);

check(
  "输入框聚焦 / 失焦切换 listening（P1 触发点，状态机先就位）",
  transition("idle", "INPUT_FOCUS") === "listening" &&
    transition("listening", "INPUT_BLUR") === "idle" &&
    transition("listening", "CHAT_START") === "thinking",
);

check(
  "状态机对所有状态 × 所有事件都不抛错，未知组合保持原状",
  (() => {
    const events: MascotEvent[] = [
      "CHAT_START", "STATUS_FRAME", "STREAM_PROGRESS", "STREAM_DONE",
      "STREAM_ERROR", "DOC_SAVED", "PUBLISH_OK", "CONFLICT", "INPUT_FOCUS",
      "INPUT_BLUR", "WAKE", "IDLE_TIMEOUT", "SETTLE",
    ];
    for (const state of MASCOT_STATES) {
      for (const event of events) {
        const next = transition(state, event);
        if (!MASCOT_STATES.includes(next)) return false;
      }
    }
    return transition("weaving", "WAKE") === "weaving";
  })(),
);

/* ── 素材：存在、正方形、六张原图 + 一张复用 ────────────────────────── */

check(
  "七态都有素材路径，listening 复用 idle",
  MASCOT_STATES.length === 7 &&
    MASCOT_STATES.every((s) => STATE_ART[s].startsWith("/mascot/")) &&
    STATE_ART.listening === STATE_ART.idle,
);

check(
  "六个状态的 PNG 都存在且非空",
  ["idle", "thinking", "weaving", "celebrating", "error", "sleeping"].every(
    (s) => existsSync(assetPath(s)) && statSync(assetPath(s)).size > 1024,
  ),
);

check(
  "每张素材都是 256×256 的 PNG（IHDR 校验）",
  ["idle", "thinking", "weaving", "celebrating", "error", "sleeping"].every((s) => {
    const buf = readFileSync(assetPath(s));
    const isPng = buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    return isPng && buf.readUInt32BE(16) === ASSET_SIZE && buf.readUInt32BE(20) === ASSET_SIZE;
  }),
);

check(
  "七态都有微动效 class，且名字落在 globals.css 里定义过",
  (() => {
    const css = readFileSync(`${root}/src/app/globals.css`, "utf8");
    return MASCOT_STATES.every((s) => {
      const anim = STATE_ANIM[s];
      return anim.startsWith("mascot-") && css.includes(`.${anim} {`);
    });
  })(),
);

/* ── 色板：素材主色与 tokens 同源 ────────────────────────────────────── */

check(
  "色板出处锁定 tokens.ts（丝线品牌蓝 / 身体中性白）",
  ART_PALETTE_SOURCE.silk === BRAND_HEX[600] &&
    ART_PALETTE_SOURCE.silkHighlight === BRAND_HEX[400] &&
    ART_PALETTE_SOURCE.body === NEUTRAL_HEX[0] &&
    ART_PALETTE_SOURCE.outline === NEUTRAL_HEX[900],
);

/* ── P1：气泡追问投递通道 ──────────────────────────────────────────────
 * store 在 node 环境可导入：createJSONStorage 拿不到 localStorage 会静默
 * 降级为无持久化，状态机与瞬时态照常工作（skipHydration 兜底）。 */

check(
  "气泡追问：nonce 递增可感知重复点击，clearFollowup 消费后清空",
  (() => {
    const store = useMascotStore.getState();
    store.askFollowup("展开讲讲");
    const first = useMascotStore.getState().followup;
    store.askFollowup("展开讲讲");
    const second = useMascotStore.getState().followup;
    const ok =
      !!first &&
      !!second &&
      second.nonce > first.nonce &&
      second.text === "展开讲讲";
    useMascotStore.getState().clearFollowup();
    return ok && useMascotStore.getState().followup === null;
  })(),
);

check(
  "persist 只存偏好：追问与状态机状态都不落 localStorage",
  (() => {
    const opts = useMascotStore.persist.getOptions() as {
      partialize?: (s: Record<string, unknown>) => Record<string, unknown>;
    };
    if (!opts.partialize) return false;
    const persisted = opts.partialize({
      status: "weaving",
      position: null,
      focusMode: false,
      hidden: false,
      followup: { text: "x", nonce: 1 },
      pulse: { seq: 1, action: "stitch", kind: "chart" },
    });
    return (
      "hidden" in persisted &&
      "focusMode" in persisted &&
      "position" in persisted &&
      !("followup" in persisted) &&
      !("pulse" in persisted) &&
      !("status" in persisted)
    );
  })(),
);

/* ── P2：块感知脉冲 ──────────────────────────────────────────────────── */

check(
  "块 kind → 脉冲动作：视觉块歪头、表格数数、其余抖一针",
  pulseActionFor("chart") === "peek" &&
    pulseActionFor("canvas") === "peek" &&
    pulseActionFor("scene3d") === "peek" &&
    pulseActionFor("table") === "count" &&
    pulseActionFor("markdown") === "stitch" &&
    pulseActionFor("degraded") === "stitch" &&
    pulseActionFor("不认识的kind") === "stitch",
);

check(
  "blockSettled：seq 递增（同 kind 连续两块也能各播一次），action 由映射决定",
  (() => {
    useMascotStore.getState().blockSettled("chart");
    const first = useMascotStore.getState().pulse;
    useMascotStore.getState().blockSettled("chart");
    const second = useMascotStore.getState().pulse;
    useMascotStore.getState().blockSettled("table");
    const third = useMascotStore.getState().pulse;
    const ok =
      !!first &&
      !!second &&
      !!third &&
      second.seq > first.seq &&
      second.action === "peek" &&
      third.seq > second.seq &&
      third.action === "count";
    // 清场：脉冲是 dock 消费的一次性态，测试不残留。
    useMascotStore.setState({ pulse: null });
    return ok;
  })(),
);

/* ── P2：丝线跟随色板换装 ──────────────────────────────────────────────
 * 素材丝线是基准色相 222 的品牌蓝；换色板时按 tokens 的派生策略
 * （dh = 目标色相 − 222）做 hue-rotate + saturate，中性身体不动。 */

check(
  "ART_SILK_HUE 与 tokens 基准色相同源（BRAND_HSL 600 的色相）",
  ART_SILK_HUE === parseInt(BRAND_HSL[600], 10),
);

check(
  "mascotSilkFilter：默认色板不加 filter，五个预设色板按色相旋转 + 饱和倍率",
  mascotSilkFilter(undefined) === undefined &&
    mascotSilkFilter("cosmos") === undefined &&
    mascotSilkFilter("不存在的色板") === undefined &&
    mascotSilkFilter("indigo") === "hue-rotate(23deg) saturate(1)" &&
    mascotSilkFilter("violet") === "hue-rotate(46deg) saturate(1)" &&
    mascotSilkFilter("ember") === "hue-rotate(127deg) saturate(1)" &&
    mascotSilkFilter("ochre") === "hue-rotate(-192deg) saturate(0.9)" &&
    mascotSilkFilter("graphite") === "hue-rotate(-2deg) saturate(0.55)",
);

check(
  "三个脉冲动画 class 都在 globals.css 里定义过",
  (() => {
    const css = readFileSync(`${root}/src/app/globals.css`, "utf8");
    return ["stitch", "peek", "count"].every((a) => {
      return css.includes(`@keyframes mascot-pulse-${a}`) && css.includes(`.mascot-pulse-${a} {`);
    });
  })(),
);
