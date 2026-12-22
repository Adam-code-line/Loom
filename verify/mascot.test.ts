/**
 * 鲁姆（虚拟形象 P0）回归。
 *
 * 锁三件事：状态机转移表（方案 §3.1）、七态素材齐备且规格统一（§2.3）、
 * 色板出处仍是 tokens.ts（§2.2 与 AGENTS 第 2 条硬规矩）。
 * 不测 React 组件：渲染器没有纯函数契约可断言，靠起服务肉眼看。
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { unzlibSync } from "fflate";

import { BRAND_HEX, BRAND_HSL, DEFAULT_PALETTE_ID, NEUTRAL_HEX } from "@/lib/theme/tokens";
import {
  IDLE_SLEEP_MS,
  pulseActionFor,
  SETTLE_MS,
  transition,
  type MascotEvent,
} from "@/lib/mascot/machine";
import {
  MOOD_MAX_CHARS,
  moodLinesFor,
  pickMoodLine,
  resolveMascotArea,
  STATE_MOOD_LINES,
} from "@/lib/mascot/mood";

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
  MASCOT_SIZES,
  mascotFilterFromAppearance,
  mascotSilkFilter,
  MASCOT_STATES,
  resolveMascotSize,
  STATE_ANIM,
  STATE_ART,
} from "@/lib/mascot/sprite";
import {
  BUBBLE_AUTO_HIDE_MS,
  CLICK_SLOP,
  DOUBLE_CLICK_MS,
  DRAG_TILT_MAX,
  HOVER_HIDE_DELAY_MS,
  LONG_PRESS_MS,
  RETURN_ANTICIPATION_MS,
  RETURN_HOP_MAX_PX,
  RETURN_HOP_MIN_PX,
  RETURN_LANDING_MS,
  RETURN_MAX_MS,
  RETURN_MIN_MS,
  RETURN_RIPPLE_MS,
  RETURN_TILT_MAX_DEG,
  TOUCH_COOLDOWN_MS,
  canPet,
  clampPosition,
  dragTiltFor,
  isClickGesture,
  isDoubleClick,
  resolveReturnFrame,
  returnDurationFor,
  returnHopFor,
  returnTiltFor,
  snapPosition,
} from "@/lib/mascot/gesture";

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

/** 解码 8-bit RGBA 非隔行 PNG，按 alpha > 10 算有效内容外接框（不引入图像库）。 */
function pngInkBox(file: string) {
  const buf = readFileSync(file);
  let width = 0;
  let height = 0;
  const idat: Uint8Array[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    if (type === "IHDR") {
      width = buf.readUInt32BE(off + 8);
      height = buf.readUInt32BE(off + 12);
      if (buf[off + 16] !== 8 || buf[off + 17] !== 6 || buf[off + 20] !== 0) {
        throw new Error(`unexpected PNG format: ${file}`);
      }
    } else if (type === "IDAT") {
      idat.push(buf.subarray(off + 8, off + 8 + len));
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  const raw = unzlibSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * bpp;
  const out = new Uint8Array(height * stride);
  let prev = new Uint8Array(stride);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const row = raw.subarray(pos, pos + stride);
    pos += stride;
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let val = row[i];
      if (filter === 1) val = (val + a) & 255;
      else if (filter === 2) val = (val + b) & 255;
      else if (filter === 3) val = (val + ((a + b) >> 1)) & 255;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        val = (val + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      cur[i] = val;
    }
    prev = cur;
  }
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (out[y * stride + x * 4 + 3] > 10) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  return { w: right - left + 1, h: bottom - top + 1, bottom };
}

const SIX_STATES = ["idle", "thinking", "weaving", "celebrating", "error", "sleeping"];

check(
  "六态素材角色本体大小一致（内容高度差 ≤15%，不再各自铺满画布忽大忽小）",
  (() => {
    const boxes = SIX_STATES.map((s) => pngInkBox(assetPath(s)));
    const heights = boxes.map((b) => b.h);
    const ratio = Math.max(...heights) / Math.min(...heights);
    // 旧版各态按自身外接框独立缩放：最大/最小 ≈ 215/144 = 1.49。
    return ratio <= 1.15 && boxes.every((b) => b.w >= 120 && b.h >= 130);
  })(),
);

check(
  "六态素材脚底基线对齐（内容底边偏差 ≤4px），换状态身体不上下跳",
  (() => {
    const bottoms = SIX_STATES.map((s) => pngInkBox(assetPath(s)).bottom);
    return Math.max(...bottoms) - Math.min(...bottoms) <= 4;
  })(),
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
  "色板出处锁定 tokens.ts（丝线品牌金 / 身体中性白）",
  ART_PALETTE_SOURCE.silk === BRAND_HEX[600] &&
    ART_PALETTE_SOURCE.silkHighlight === BRAND_HEX[400] &&
    ART_PALETTE_SOURCE.body === NEUTRAL_HEX[0] &&
    ART_PALETTE_SOURCE.outline === NEUTRAL_HEX[900],
);

/* ── store：瞬时态与持久化 ────────────────────────────────────────────
 * store 在 node 环境可导入：createJSONStorage 拿不到 localStorage 会静默
 * 降级为无持久化，状态机与瞬时态照常工作（skipHydration 兜底）。
 * 气泡追问通道已删除（2026-11-28：鲁姆不再承担对话功能）。 */

check(
  "persist 只存偏好：脉冲与状态机状态都不落 localStorage",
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
      size: "auto",
      followPointer: true,
      blink: true,
      pulses: true,
      pulse: { seq: 1, action: "stitch", kind: "chart" },
    });
    return (
      "hidden" in persisted &&
      "focusMode" in persisted &&
      "position" in persisted &&
      "size" in persisted &&
      "followPointer" in persisted &&
      "blink" in persisted &&
      "pulses" in persisted &&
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
    pulseActionFor("whiteboard") === "peek" &&
    pulseActionFor("component") === "peek" &&
    pulseActionFor("form") === "peek" &&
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
 * 素材丝线烤在历史品牌蓝（基准色相 222）里；基表品牌色是赭金 30，
 * 站点默认色板是玄墨 220（2026-12-21 拍板）。换色板时按 tokens 的派生
 * 策略做 hue-rotate + saturate，中性身体不动。 */

check(
  "恒等色板（赭金）的丝线滤镜把素材色相补偿到基表品牌 600 档（30 − 222 = −192°）",
  ART_SILK_HUE === 222 &&
    mascotSilkFilter("ochre") ===
      `hue-rotate(${parseInt(BRAND_HSL[600], 10) - ART_SILK_HUE}deg) saturate(1)`,
);

check(
  "站点默认色板（玄墨）的丝线滤镜跟着玄墨色相/饱和走（220 − 222 = −2°，×0.55）",
  DEFAULT_PALETTE_ID === "graphite" &&
    mascotSilkFilter(DEFAULT_PALETTE_ID) === "hue-rotate(-2deg) saturate(0.55)",
);

check(
  "mascotSilkFilter：未知/未加载不加 filter，六个预设色板按色相差旋转 + 饱和倍率",
  mascotSilkFilter(undefined) === undefined &&
    mascotSilkFilter("不存在的色板") === undefined &&
    mascotSilkFilter("ochre") === "hue-rotate(-192deg) saturate(1)" &&
    mascotSilkFilter("cosmos") === "hue-rotate(10deg) saturate(1)" &&
    mascotSilkFilter("indigo") === "hue-rotate(23deg) saturate(1)" &&
    mascotSilkFilter("violet") === "hue-rotate(46deg) saturate(1)" &&
    mascotSilkFilter("ember") === "hue-rotate(127deg) saturate(1)" &&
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

/* ── 交互 I1：手势阈值、落位吸附与动效收敛 ─────────────────────────── */

check(
  "手势阈值：点击/拖拽分界 6px，长按 450ms，冷却 400ms，双击 280ms，气泡 5s",
  CLICK_SLOP === 6 &&
    LONG_PRESS_MS === 450 &&
    TOUCH_COOLDOWN_MS === 400 &&
    DOUBLE_CLICK_MS === 280 &&
    BUBBLE_AUTO_HIDE_MS === 5000 &&
    HOVER_HIDE_DELAY_MS === 140 &&
    DRAG_TILT_MAX === 6 &&
    dragTiltFor(0) === 0 &&
    dragTiltFor(30) === 3 &&
    dragTiltFor(200) === 6 &&
    dragTiltFor(-200) === -6 &&
    isClickGesture(5) &&
    !isClickGesture(6) &&
    isDoubleClick(1000, 1200) &&
    !isDoubleClick(1000, 1281) &&
    !isDoubleClick(null, 1200) &&
    canPet(null, 0) &&
    !canPet(1000, 1399) &&
    canPet(1000, 1400),
);

check(
  "拉拽边界：clamp 进视口安全边距（视口再小也不落到负坐标）",
  (() => {
    const vp = { width: 1280, height: 800 };
    const clamped = clampPosition({ x: -50, y: 900 }, 96, vp);
    const tiny = clampPosition({ x: 200, y: 200 }, 96, { width: 60, height: 60 });
    return clamped.x === 8 && clamped.y === 800 - 96 - 8 && tiny.x === 8 && tiny.y === 8;
  })(),
);

check(
  "松手落位：自由位置保留，贴边 48px 对齐，角落 96px 内吸附最近角落",
  (() => {
    const vp = { width: 1280, height: 800 };
    const free = snapPosition({ x: 400, y: 300 }, 96, vp);
    const edge = snapPosition({ x: 30, y: 300 }, 96, vp);
    const corner = snapPosition({ x: 1280 - 96 - 80, y: 800 - 96 - 80 }, 96, vp);
    const out = snapPosition({ x: 1280 + 50, y: 900 }, 96, vp);
    return (
      free.x === 400 &&
      free.y === 300 &&
      edge.x === 8 &&
      edge.y === 300 &&
      corner.x === 1280 - 96 - 8 &&
      corner.y === 800 - 96 - 8 &&
      out.x === 1280 - 96 - 8 &&
      out.y === 800 - 96 - 8
    );
  })(),
);

/* ── 交互 I2：情境文案与块感知扩展 ─────────────────────────────────── */

check(
  "页面区域派生：对话 / 文档 / 知识区 / 任务 / 设置 / 其他",
  resolveMascotArea("/c/new") === "chat" &&
    resolveMascotArea("/c/abc") === "chat" &&
    resolveMascotArea("/docs/123") === "docs" &&
    resolveMascotArea("/docs/wiki") === "wiki" &&
    resolveMascotArea("/docs/wiki/structure") === "wiki" &&
    resolveMascotArea("/tasks") === "tasks" &&
    resolveMascotArea("/settings") === "settings" &&
    resolveMascotArea("/") === "other",
);

check(
  "心情文案：七态都有 1~4 条短句且每条 ≤18 字，页面点缀回落状态文案",
  (() => {
    const allWithinLimit = MASCOT_STATES.every((state) => {
      const lines = STATE_MOOD_LINES[state];
      return (
        lines.length > 0 &&
        lines.every((line) => Array.from(line).length <= MOOD_MAX_CHARS)
      );
    });
    const allStatesHaveScoped = MASCOT_STATES.every(
      (state) => moodLinesFor(state, "other").length === STATE_MOOD_LINES[state].length,
    );
    const docsLines = moodLinesFor("idle", "docs");
    return (
      allWithinLimit &&
      allStatesHaveScoped &&
      docsLines[0] === "这页织得挺密。" &&
      docsLines.length === STATE_MOOD_LINES.idle.length + 1 &&
      Array.from(pickMoodLine("idle", "other", null, () => 0)).length <= MOOD_MAX_CHARS
    );
  })(),
);

check(
  "pickMoodLine：避开上一条文案，rng 可注入（回归确定性）",
  (() => {
    const prev = STATE_MOOD_LINES.idle[0];
    const picked = pickMoodLine("idle", "other", prev, () => 0);
    const next = pickMoodLine("idle", "other", picked, () => 0);
    return picked === STATE_MOOD_LINES.idle[1] && next === STATE_MOOD_LINES.idle[0];
  })(),
);

/* ── 交互 I3：尺寸档位、外观口径与暗色层次 ─────────────────────────── */

check(
  "尺寸档位：自动窄屏 72 / 宽屏 96，手动 72/96/120，非法值回落自动",
  MASCOT_SIZES.sm === 72 &&
    MASCOT_SIZES.md === 96 &&
    MASCOT_SIZES.lg === 120 &&
    resolveMascotSize("auto", 400) === 72 &&
    resolveMascotSize("auto", 639) === 72 &&
    resolveMascotSize("auto", 640) === 96 &&
    resolveMascotSize(undefined, 1280) === 96 &&
    resolveMascotSize("sm", 1280) === 72 &&
    resolveMascotSize("md", 400) === 96 &&
    resolveMascotSize("lg", 400) === 120 &&
    resolveMascotSize("bogus", 1280) === 96 &&
    resolveMascotSize(null, 400) === 72,
);

check(
  "丝线换色口径唯一：dock 与设置页预览都从外观偏好派生，缺省回落默认色板",
  mascotFilterFromAppearance(undefined) === mascotSilkFilter(DEFAULT_PALETTE_ID) &&
    mascotFilterFromAppearance({ palette: DEFAULT_PALETTE_ID }) ===
      mascotSilkFilter(DEFAULT_PALETTE_ID) &&
    mascotFilterFromAppearance({ palette: "no-such" }) === undefined &&
    mascotFilterFromAppearance("bad") === mascotSilkFilter(DEFAULT_PALETTE_ID),
);

check(
  "I3 暗色层次：mascot-figure 的投影来自 tokens 变量（无颜色字面量）",
  (() => {
    const css = readFileSync(`${root}/src/app/globals.css`, "utf8");
    return (
      css.includes(".mascot-figure {") &&
      css.includes(".dark .mascot-figure {") &&
      css.includes("hsl(var(--foreground)")
    );
  })(),
);

check(
  "悬浮菜单入口贴近本体且有拖动反馈样式（不再悬空 -top-8）",
  (() => {
    const css = readFileSync(`${root}/src/app/globals.css`, "utf8");
    const dock = readFileSync(`${root}/src/components/mascot/MascotDock.tsx`, "utf8");
    return (
      dock.includes("absolute right-0 top-0") &&
      !dock.includes("absolute -top-8") &&
      dock.includes("HOVER_HIDE_DELAY_MS") &&
      dock.includes("mascot-dragging") &&
      ["mascot-grab", "mascot-grabbing", "mascot-dragging"].every((c) =>
        css.includes(`.${c}`),
      ) &&
      css.includes(".mascot-dragging .mascot-figure {")
    );
  })(),
);

check(
  "归位动画参数：时长 360~620ms 随距离自适应，抬升 12~32px，倾斜 ±8°",
  RETURN_MIN_MS === 360 &&
    RETURN_MAX_MS === 620 &&
    RETURN_ANTICIPATION_MS === 80 &&
    RETURN_LANDING_MS === 140 &&
    RETURN_HOP_MIN_PX === 12 &&
    RETURN_HOP_MAX_PX === 32 &&
    RETURN_TILT_MAX_DEG === 8 &&
    RETURN_RIPPLE_MS === 360 &&
    returnDurationFor(0) === 360 &&
    returnDurationFor(500) === 500 &&
    returnDurationFor(5000) === 620 &&
    returnHopFor(0) === 12 &&
    returnHopFor(5000) === 32 &&
    returnTiltFor(0) === 0 &&
    returnTiltFor(240) === 8 &&
    returnTiltFor(-1000) === -8,
);

check(
  "归位三阶段帧：蓄力压扁 → 拱形跃迁（抬升/倾斜）→ 落地回弹到原尺寸",
  (() => {
    const from = { x: 100, y: 100 };
    const to = { x: 1100, y: 700 };
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const durationMs = returnDurationFor(distance);
    const params = {
      from,
      to,
      durationMs,
      hopPx: returnHopFor(distance),
      tiltDeg: returnTiltFor(to.x - from.x),
    };
    const start = resolveReturnFrame(0, params);
    const anticip = resolveReturnFrame(RETURN_ANTICIPATION_MS, params);
    const flightMs = durationMs - RETURN_ANTICIPATION_MS - RETURN_LANDING_MS;
    const mid = resolveReturnFrame(RETURN_ANTICIPATION_MS + flightMs / 2, params);
    const landing = resolveReturnFrame(durationMs - RETURN_LANDING_MS + 1, params);
    const end = resolveReturnFrame(durationMs, params);
    return (
      Math.abs(start.x - from.x) < 1e-6 &&
      Math.abs(start.y - from.y) < 1e-6 &&
      Math.abs(anticip.x - from.x) < 1e-6 &&
      Math.abs(anticip.scaleY - 0.92) < 1e-6 &&
      mid.translateY < -RETURN_HOP_MIN_PX &&
      Math.abs(mid.rotate) > 0 &&
      mid.x > from.x &&
      mid.x < to.x &&
      Math.abs(landing.x - to.x) < 1e-6 &&
      Math.abs(landing.y - to.y) < 1e-6 &&
      landing.scaleY < 1 &&
      Math.abs(end.x - to.x) < 1e-6 &&
      Math.abs(end.y - to.y) < 1e-6 &&
      Math.abs(end.translateY) < 1e-6 &&
      Math.abs(end.rotate) < 1e-6 &&
      Math.abs(end.scaleX - 1) < 1e-6 &&
      Math.abs(end.scaleY - 1) < 1e-6
    );
  })(),
);

check(
  "菜单 Portal 事件不触发 dock 拖拽/摸头，归位走弧线跳回与落点涟漪",
  (() => {
    const dock = readFileSync(`${root}/src/components/mascot/MascotDock.tsx`, "utf8").replace(
      /\r\n/g,
      "\n",
    );
    const css = readFileSync(`${root}/src/app/globals.css`, "utf8");
    return (
      dock.includes("function isDockPointerEvent") &&
      dock.includes("e.currentTarget.contains(e.target as Node)") &&
      (dock.match(/isDockPointerEvent\(e\)/g) ?? []).length >= 3 &&
      dock.includes("resolveReturnFrame") &&
      dock.includes("returnDurationFor") &&
      dock.includes("setReturnAnim") &&
      dock.includes("mascot-land-ripple") &&
      css.includes("@keyframes mascot-land-ripple") &&
      css.includes(".mascot-land-ripple {") &&
      css.includes("hsl(var(--primary) / 0.45)")
    );
  })(),
);

check(
  "I1 动效：交叉淡入/摸摸头/吸附在 globals.css 定义，已去掉入场与脉冲放大",
  (() => {
    const css = readFileSync(`${root}/src/app/globals.css`, "utf8");
    return (
      ["mascot-fade-in", "mascot-fade-out", "mascot-pet", "mascot-settling"].every((c) =>
        css.includes(`.${c} {`),
      ) &&
      !css.includes(".mascot-appear") &&
      !css.includes("scale(1.04)") &&
      !css.includes("scale(1.05, 0.95)")
    );
  })(),
);
