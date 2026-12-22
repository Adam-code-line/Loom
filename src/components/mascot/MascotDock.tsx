"use client";

import {
  ArrowDownRight,
  EyeOff,
  Moon,
  MoreHorizontal,
} from "lucide-react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { toast } from "sonner";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { APPEARANCE_SCOPE, usePref } from "@/lib/preferences/store";
import { useMascotStore } from "@/lib/mascot/store";
import {
  BUBBLE_AUTO_HIDE_MS,
  CLICK_SLOP,
  DEFAULT_INSET,
  DRAG_EDGE,
  HOVER_HIDE_DELAY_MS,
  LONG_PRESS_MS,
  RETURN_RIPPLE_MS,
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
  type ReturnFrame,
} from "@/lib/mascot/gesture";
import { logEvent } from "@/lib/observability";
import { pickMoodLine, resolveMascotArea } from "@/lib/mascot/mood";
import {
  MASCOT_STATES,
  STATE_ANIM,
  STATE_ART,
  mascotFilterFromAppearance,
  resolveMascotSize,
  type MascotState,
} from "@/lib/mascot/sprite";
import { cn } from "@/lib/utils";

/**
 * 鲁姆的右下角 dock（方案 §4）。
 *
 * P0：按状态换图、可拖拽并记住位置、悬停给专注/隐藏开关。
 * P1：视线跟随（整只朝鼠标方向挪 1~3px）、随机眨眼、点击弹出气泡。
 * 2026-11-28：气泡里的预设追问词已删除（用户反馈"没什么用"）——鲁姆不再
 *     承担对话功能，点击只冒一句随机心情短句，它是陪伴用的电子宠物。
 * 2026-12-22：交互与体验优化 I1（docs/02-3D与世界块/虚拟形象交互与体验优化方案.md）：
 *     点击/轻触/Enter 摸摸头 + 冷却；右键/触屏长按/键盘呼出操作菜单；
 *     桌面双击归位；拖拽松手贴边吸附；隐藏 toast 可撤销；气泡 5s 自动收起
 *     （悬停/聚焦暂停）；状态切交叉淡入、去掉入场与瞬时缩放；空闲预加载素材。
 * 2026-12-22 I2：气泡文案迁移到 `lib/mascot/mood.ts`（状态 + 页面区域感知）；
 *     块脉冲补齐 whiteboard / component / form → peek。
 * 2026-12-22 I3：尺寸档位 auto/sm/md/lg（窄屏自动降档）；视线跟随 / 眨眼 /
 *     块脉冲偏好开关；暗色投影层次。
 *
 * 分享页 /p/* 与登录页不渲染——分享页是给别人看的只读快照，登录页没有对话，
 * 都不该出现一只正在"想事情"的宠物。
 */

/** 视线跟随的最大位移（px）：低频小事，动多了就成跟踪狂了。 */
const GAZE_MAX = 3;
/** 状态图交叉淡入/淡出时长（ms），与 globals.css 的 mascot-fade-* 对齐。 */
const CROSSFADE_MS = 150;
/** 摸摸头压缩回弹动画时长（ms），与 globals.css 的 mascot-pet 对齐。 */
const PET_ANIM_MS = 340;
/** 松手吸附动画时长（ms），与 globals.css 的 mascot-settling 对齐。 */
const SETTLE_MS = 180;

interface DragState {
  dx: number;
  dy: number;
  startX: number;
  moved: number;
  suppressClick: boolean;
  lastPos: { x: number; y: number } | null;
}

export function MascotDock() {
  const pathname = usePathname();
  const status = useMascotStore((s) => s.status);
  const position = useMascotStore((s) => s.position);
  const focusMode = useMascotStore((s) => s.focusMode);
  const hidden = useMascotStore((s) => s.hidden);
  const setPosition = useMascotStore((s) => s.setPosition);
  const setFocusMode = useMascotStore((s) => s.setFocusMode);
  const setHidden = useMascotStore((s) => s.setHidden);
  const sizePref = useMascotStore((s) => s.size);
  const followPointer = useMascotStore((s) => s.followPointer);
  const blinkEnabled = useMascotStore((s) => s.blink);
  const pulsesEnabled = useMascotStore((s) => s.pulses);

  const [viewportWidth, setViewportWidth] = useState(1280);
  const [hovered, setHovered] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [livePos, setLivePos] = useState<{ x: number; y: number } | null>(null);
  const [settling, setSettling] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dragTilt, setDragTilt] = useState(0);
  const [returnAnim, setReturnAnim] = useState<ReturnFrame | null>(null);
  const [landRipple, setLandRipple] = useState(false);
  const [gaze, setGaze] = useState({ x: 0, y: 0 });
  const [blink, setBlink] = useState(false);
  const [bubbleOpen, setBubbleOpen] = useState(false);
  const [bubbleLine, setBubbleLine] = useState<string | null>(null);
  const [bubbleSeq, setBubbleSeq] = useState(0);
  const [pulseAnim, setPulseAnim] = useState<string | null>(null);
  const [petAnim, setPetAnim] = useState(false);

  // 状态图交叉淡入：shown 是当前显示的图，previous 短暂保留做淡出。
  const size = resolveMascotSize(sizePref, viewportWidth);
  const effective: MascotState =
    focusMode && status !== "celebrating" && status !== "error" ? "sleeping" : status;
  const [shown, setShown] = useState<MascotState>(effective);
  const [previous, setPrevious] = useState<MascotState | null>(null);

  const dockRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const hoverHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gazeRafRef = useRef(0);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleRafRef = useRef(0);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const returnRafRef = useRef(0);
  const returnRippleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const returnLastPosRef = useRef<{ x: number; y: number } | null>(null);
  const lastClickAtRef = useRef<number | null>(null);
  const lastPetAtRef = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<string>("mouse");
  const keyboardFocusRef = useRef(false);
  const bubbleRemainRef = useRef(BUBBLE_AUTO_HIDE_MS);

  const quiet = pathname.startsWith("/p/") || pathname.startsWith("/login");

  // skipHydration 的配套动作：只在客户端挂载后读 localStorage（§7）。
  // 重新水合后按当前视口与档位把旧位置 clamp 回可视区。
  useEffect(() => {
    void useMascotStore.persist.rehydrate().then(() => {
      const state = useMascotStore.getState();
      if (!state.position) return;
      const vw = window.innerWidth;
      const s = resolveMascotSize(state.size, vw);
      const clamped = clampPosition(state.position, s, {
        width: vw,
        height: window.innerHeight,
      });
      if (clamped.x !== state.position.x || clamped.y !== state.position.y) {
        state.setPosition(clamped);
      }
    });
  }, []);

  // 区分键盘焦点与鼠标点击带来的焦点：只有键盘 Tab 聚焦才暂停气泡并露出「⋯」。
  useEffect(() => {
    const onKeyDown = () => {
      keyboardFocusRef.current = true;
    };
    const onPointerDown = () => {
      keyboardFocusRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);

  // 用户活动 = 唤醒 + 空闲计时重新起算。节流 1s，避免每次按键都发事件。
  useEffect(() => {
    let last = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - last < 1000) return;
      last = now;
      useMascotStore.getState().send("WAKE");
    };
    window.addEventListener("pointerdown", onActivity);
    window.addEventListener("keydown", onActivity);
    return () => {
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
    };
  }, []);

  // 视线跟随：整只往鼠标方向挪一点点，rAF 节流；专注模式 / 关闭偏好 / 减少动效下不动。
  useEffect(() => {
    if (focusMode || !followPointer) {
      setGaze((prev) => (prev.x === 0 && prev.y === 0 ? prev : { x: 0, y: 0 }));
      return;
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const onMove = (e: globalThis.PointerEvent) => {
      if (gazeRafRef.current) return;
      gazeRafRef.current = requestAnimationFrame(() => {
        gazeRafRef.current = 0;
        const el = dockRef.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height / 2);
        const dist = Math.hypot(dx, dy) || 1;
        const k = Math.min(1, dist / 320) * GAZE_MAX;
        setGaze({ x: (dx / dist) * k, y: (dy / dist) * k });
      });
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (gazeRafRef.current) cancelAnimationFrame(gazeRafRef.current);
      gazeRafRef.current = 0;
    };
  }, [focusMode, followPointer]);

  // 眨眼：2.8~6s 随机一次的快速压扁。睡觉/专注/关闭偏好时不眨（睡着不打扰）。
  useEffect(() => {
    if (focusMode || status === "sleeping" || !blinkEnabled) return;
    let t: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      t = setTimeout(() => {
        setBlink(true);
        t = setTimeout(() => {
          setBlink(false);
          schedule();
        }, 170);
      }, 2800 + Math.random() * 3200);
    };
    schedule();
    return () => {
      if (t) clearTimeout(t);
      setBlink(false);
    };
  }, [focusMode, status, blinkEnabled]);

  // 状态切换：保留上一张图做 150ms 交叉淡入，不再重挂并缩放弹入。
  useEffect(() => {
    if (shown === effective) return;
    setPrevious(shown);
    setShown(effective);
  }, [effective, shown]);

  useEffect(() => {
    if (!previous) return;
    const t = setTimeout(() => setPrevious(null), CROSSFADE_MS);
    return () => clearTimeout(t);
  }, [previous]);

  // 摸摸头压缩回弹：一次性动画，自动摘掉 class。
  useEffect(() => {
    if (!petAnim) return;
    const t = setTimeout(() => setPetAnim(false), PET_ANIM_MS);
    return () => clearTimeout(t);
  }, [petAnim]);

  // 气泡自动收起（5s）：悬停/键盘聚焦时暂停，离开后按剩余时间继续计时。
  useEffect(() => {
    if (!bubbleOpen || hovered || keyboardFocused) return;
    const startedAt = Date.now();
    const t = setTimeout(() => {
      bubbleRemainRef.current = BUBBLE_AUTO_HIDE_MS;
      setBubbleOpen(false);
    }, bubbleRemainRef.current);
    return () => {
      clearTimeout(t);
      const elapsed = Date.now() - startedAt;
      bubbleRemainRef.current = Math.max(0, bubbleRemainRef.current - elapsed);
    };
  }, [bubbleOpen, hovered, keyboardFocused, bubbleSeq]);

  // 气泡开着时 Esc 关闭（与 DocShare / InsertBlockMenu 同一规矩）。
  useEffect(() => {
    if (!bubbleOpen) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      bubbleRemainRef.current = BUBBLE_AUTO_HIDE_MS;
      setBubbleOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bubbleOpen]);

  // 块感知脉冲（P2）：store 里每来一个新脉冲就播对应的一次性动画，
  // 播完自动摘掉 class。专注模式下不打扰（鲁姆睡着，不数针脚）。
  const pulse = useMascotStore((s) => s.pulse);
  useEffect(() => {
    if (!pulse || focusMode || !pulsesEnabled) {
      setPulseAnim(null);
      return;
    }
    setPulseAnim(`mascot-pulse-${pulse.action}`);
    const t = setTimeout(() => setPulseAnim(null), 900);
    return () => clearTimeout(t);
  }, [pulse, focusMode, pulsesEnabled]);

  // 丝线跟随色板（P2）：偏好 hydrate 前按站点默认色板（玄墨）换装——
  // 素材烤的是历史蓝 222，玄墨色相 220 → −2° + 压饱和，不能留"原生蓝"。
  const appearance = usePref(APPEARANCE_SCOPE);
  const silkFilter = mascotFilterFromAppearance(appearance);

  // 空闲预加载六态素材，避免第一次切态时白闪；失败不阻塞交互但留痕。
  useEffect(() => {
    if (quiet || hidden) return;
    const sources = Array.from(new Set(MASCOT_STATES.map((s) => STATE_ART[s])));
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      let failed = 0;
      let remaining = sources.length;
      const done = () => {
        remaining -= 1;
        if (remaining > 0 || cancelled) return;
        logEvent("mascot.preload", {
          outcome: failed === 0 ? "ok" : failed === sources.length ? "error" : "partial",
          assetCount: sources.length,
          failed,
        });
      };
      sources.forEach((src) => {
        const img = new window.Image();
        img.onload = done;
        img.onerror = () => {
          failed += 1;
          done();
        };
        img.src = src;
      });
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    let idleId: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (typeof idleWindow.requestIdleCallback === "function") {
      idleId = idleWindow.requestIdleCallback(run, { timeout: 3000 });
    } else {
      timer = setTimeout(run, 1500);
    }
    return () => {
      cancelled = true;
      if (idleId !== null) idleWindow.cancelIdleCallback?.(idleId);
      if (timer) clearTimeout(timer);
    };
  }, [quiet, hidden]);

  // 视口宽度变化：更新当前生效尺寸，并把记忆位置拉回可视区。
  useEffect(() => {
    const onResize = () => {
      const vw = window.innerWidth;
      setViewportWidth(vw);
      const state = useMascotStore.getState();
      if (!state.position) return;
      const s = resolveMascotSize(state.size, vw);
      const clamped = clampPosition(state.position, s, {
        width: vw,
        height: window.innerHeight,
      });
      if (clamped.x !== state.position.x || clamped.y !== state.position.y) {
        state.setPosition(clamped);
      }
    };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 档位切换后按新尺寸重新 clamp，避免大档贴右/下边缘时越界。
  useEffect(() => {
    const state = useMascotStore.getState();
    if (!state.position) return;
    const clamped = clampPosition(state.position, size, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    if (clamped.x !== state.position.x || clamped.y !== state.position.y) {
      state.setPosition(clamped);
    }
  }, [size]);

  // 卸载清理：计时器 / rAF 都不留在后台。
  useEffect(
    () => () => {
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      if (hoverHideTimerRef.current) clearTimeout(hoverHideTimerRef.current);
      if (settleRafRef.current) cancelAnimationFrame(settleRafRef.current);
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
      if (returnRafRef.current) cancelAnimationFrame(returnRafRef.current);
      if (returnRippleTimerRef.current) clearTimeout(returnRippleTimerRef.current);
    },
    [],
  );

  if (hidden || quiet) return null;

  const pos = livePos ?? position;
  // 拖到屏幕上半部时气泡翻到下面弹，免得飞出视口。
  const bubbleBelow = pos ? pos.y < 150 : false;
  // 拖动时不露菜单入口；悬停用延迟隐藏，避免掠过边缘时「⋯」消失。
  const controlsVisible = !dragging && !returnAnim && (menuOpen || hovered || keyboardFocused);

  function clearHoverHide() {
    if (hoverHideTimerRef.current) {
      clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
  }

  function clearLongPress() {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }

  function closeBubble() {
    bubbleRemainRef.current = BUBBLE_AUTO_HIDE_MS;
    setBubbleOpen(false);
  }

  function cancelReturnAnimation(commitPosition: boolean) {
    const hadReturn = returnRafRef.current !== 0 || returnAnim !== null;
    if (returnRafRef.current) {
      cancelAnimationFrame(returnRafRef.current);
      returnRafRef.current = 0;
    }
    if (returnRippleTimerRef.current) {
      clearTimeout(returnRippleTimerRef.current);
      returnRippleTimerRef.current = null;
    }
    setLandRipple(false);
    if (!hadReturn) return;
    if (commitPosition && returnLastPosRef.current) {
      setPosition(returnLastPosRef.current);
    }
    returnLastPosRef.current = null;
    setReturnAnim(null);
    setLivePos(null);
  }

  function resetPosition() {
    if (settleRafRef.current) {
      cancelAnimationFrame(settleRafRef.current);
      settleRafRef.current = 0;
    }
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    cancelReturnAnimation(false);
    setSettling(false);

    const current = livePos ?? position;
    if (!current) {
      setLivePos(null);
      return;
    }
    const target = {
      x: Math.max(DRAG_EDGE, window.innerWidth - size - DEFAULT_INSET),
      y: Math.max(DRAG_EDGE, window.innerHeight - size - DEFAULT_INSET),
    };
    // 立即持久化归位，视觉上由 returnAnim 从当前坐标弧线跳回角落。
    setPosition(null);
    setLivePos(current);

    const dx = target.x - current.x;
    const dy = target.y - current.y;
    const distance = Math.hypot(dx, dy);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (distance < 1 || reducedMotion) {
      setLivePos(null);
      setReturnAnim(null);
      setLandRipple(false);
      return;
    }

    const duration = returnDurationFor(distance);
    const params = {
      from: current,
      to: target,
      durationMs: duration,
      hopPx: returnHopFor(distance),
      tiltDeg: returnTiltFor(dx),
    };
    setReturnAnim(resolveReturnFrame(0, params));
    returnLastPosRef.current = current;
    const startedAt = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const frame = resolveReturnFrame(elapsed, params);
      returnLastPosRef.current = { x: frame.x, y: frame.y };
      setLivePos({ x: frame.x, y: frame.y });
      setReturnAnim(frame);
      if (elapsed < duration) {
        returnRafRef.current = requestAnimationFrame(tick);
        return;
      }
      returnRafRef.current = 0;
      returnLastPosRef.current = null;
      setLivePos(null);
      setReturnAnim(null);
      setPosition(null);
      setLandRipple(true);
      returnRippleTimerRef.current = setTimeout(() => {
        returnRippleTimerRef.current = null;
        setLandRipple(false);
      }, RETURN_RIPPLE_MS);
    };
    returnRafRef.current = requestAnimationFrame(tick);
  }

  function petMascot() {
    setPetAnim(true);
    if (!bubbleOpen) bubbleRemainRef.current = BUBBLE_AUTO_HIDE_MS;
    const area = resolveMascotArea(pathname);
    setBubbleLine((prev) => pickMoodLine(effective, area, prev));
    setBubbleOpen(true);
    setBubbleSeq((n) => n + 1);
  }

  function handlePetClick() {
    const now = Date.now();
    if (lastPointerTypeRef.current === "mouse" && isDoubleClick(lastClickAtRef.current, now)) {
      lastClickAtRef.current = null;
      resetPosition();
      closeBubble();
      return;
    }
    lastClickAtRef.current = now;
    if (!canPet(lastPetAtRef.current, now)) return;
    lastPetAtRef.current = now;
    if (bubbleOpen) {
      closeBubble();
      return;
    }
    petMascot();
  }

  function handlePetKey() {
    const now = Date.now();
    if (!canPet(lastPetAtRef.current, now)) return;
    lastPetAtRef.current = now;
    if (bubbleOpen) {
      closeBubble();
      return;
    }
    petMascot();
  }

  function hideMascot() {
    closeBubble();
    setHidden(true);
    toast("鲁姆已隐藏", {
      description: "可在 设置 → 虚拟形象 恢复",
      duration: 5000,
      action: { label: "恢复", onClick: () => setHidden(false) },
    });
  }

  // Radix 菜单内容通过 Portal 渲染到 body，但 React 事件会沿组件树冒泡回 dock；
  // 不拦住的话，点菜单项会被 dock 当成拖拽/摸头（还会 setPointerCapture 抢走 pointerup，
  // 导致菜单项 onSelect 永远不触发）。只接受 DOM 上真正位于 dock 内部的指针事件。
  function isDockPointerEvent(e: PointerEvent<HTMLDivElement>): boolean {
    return e.currentTarget.contains(e.target as Node);
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (!isDockPointerEvent(e)) return;
    if (e.button !== 0) return;
    // 归位途中按下：先取消动画并停在当前帧，方便立刻重新抓起。
    if (returnRafRef.current || returnAnim) cancelReturnAnimation(true);
    const rect = e.currentTarget.getBoundingClientRect();
    dragRef.current = {
      dx: e.clientX - rect.left,
      dy: e.clientY - rect.top,
      startX: e.clientX,
      moved: 0,
      suppressClick: false,
      lastPos: null,
    };
    lastPointerTypeRef.current = e.pointerType || "mouse";
    e.currentTarget.setPointerCapture(e.pointerId);
    clearLongPress();
    if (e.pointerType !== "mouse") {
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        if (!dragRef.current || dragRef.current.moved >= CLICK_SLOP) return;
        dragRef.current.suppressClick = true;
        setMenuOpen(true);
      }, LONG_PRESS_MS);
    }
    // 按下即中止正在进行的吸附过渡。
    if (settleRafRef.current) {
      cancelAnimationFrame(settleRafRef.current);
      settleRafRef.current = 0;
    }
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    setSettling(false);
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!isDockPointerEvent(e)) return;
    const drag = dragRef.current;
    if (!drag) return;
    drag.moved += Math.abs(e.movementX) + Math.abs(e.movementY);
    if (drag.moved < CLICK_SLOP) return;
    clearLongPress();
    if (!dragging) setDragging(true);
    setDragTilt(Math.round(dragTiltFor(e.clientX - drag.startX) * 10) / 10);
    const next = clampPosition(
      { x: e.clientX - drag.dx, y: e.clientY - drag.dy },
      size,
      { width: window.innerWidth, height: window.innerHeight },
    );
    drag.lastPos = next;
    setLivePos(next);
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    if (!isDockPointerEvent(e)) return;
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    clearLongPress();
    setDragging(false);
    setDragTilt(0);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // 指针已经释放（例如指针被系统取消）时忽略。
    }
    if (drag.suppressClick) return;

    if (!isClickGesture(drag.moved)) {
      const released = drag.lastPos;
      if (!released) return;
      const snapped = snapPosition(released, size, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      const changed = snapped.x !== released.x || snapped.y !== released.y;
      if (!changed) {
        setPosition(snapped);
        setLivePos(null);
        return;
      }
      // 先挂上 transition class 保持当前坐标，下一帧再改 left/top 才能平滑吸附。
      setSettling(true);
      settleRafRef.current = requestAnimationFrame(() => {
        settleRafRef.current = 0;
        setPosition(snapped);
        setLivePos(null);
        settleTimerRef.current = setTimeout(() => {
          settleTimerRef.current = null;
          setSettling(false);
        }, SETTLE_MS);
      });
      return;
    }

    handlePetClick();
  }

  function onPointerCancel() {
    dragRef.current = null;
    clearLongPress();
    setDragging(false);
    setDragTilt(0);
    setSettling(false);
  }

  function onDockKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handlePetKey();
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      setMenuOpen(true);
    }
  }

  function onDockFocus() {
    if (keyboardFocusRef.current) setKeyboardFocused(true);
  }

  function onDockBlur(e: FocusEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setKeyboardFocused(false);
    }
  }

  return (
    <div
      ref={dockRef}
      data-testid="mascot-dock"
      title="鲁姆（Lum）· 点击摸摸，拖动挪位置"
      className={cn(
        "print:hidden fixed z-40 select-none touch-none",
        settling && "mascot-settling",
      )}
      style={
        pos
          ? { left: pos.x, top: pos.y, width: size, height: size }
          : { right: DEFAULT_INSET, bottom: DEFAULT_INSET, width: size, height: size }
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerEnter={(e) => {
        if (e.pointerType !== "mouse") return;
        clearHoverHide();
        setHovered(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "mouse") return;
        clearHoverHide();
        hoverHideTimerRef.current = setTimeout(() => {
          hoverHideTimerRef.current = null;
          setHovered(false);
        }, HOVER_HIDE_DELAY_MS);
      }}
      onFocus={onDockFocus}
      onBlur={onDockBlur}
      onContextMenu={(e) => {
        if (!e.currentTarget.contains(e.target as Node)) return;
        e.preventDefault();
        setMenuOpen(true);
      }}
    >
      {/* 落地涟漪：归位动画结束瞬间在角落淡出一次，颜色来自 --primary。 */}
      {landRipple ? <span aria-hidden className="mascot-land-ripple pointer-events-none" /> : null}

      {/* 操作菜单（右键 / 触屏长按 / 键盘 / 悬停与聚焦时的「⋯」入口共用） */}
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            title="更多操作"
            aria-label="鲁姆操作菜单"
            onPointerDown={(e) => e.stopPropagation()}
            className={cn(
              "bar-surface absolute right-0 top-0 z-20 flex items-center rounded-full border border-border p-1.5 text-muted-foreground shadow-panel transition-opacity hover:text-foreground motion-reduce:transition-none",
              controlsVisible ? "opacity-100" : "pointer-events-none opacity-0",
            )}
          >
            <MoreHorizontal className="size-3" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="w-44">
          <DropdownMenuLabel>鲁姆（Lum）</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => setFocusMode(!focusMode)}>
            <Moon className="size-3" />
            {focusMode ? "退出专注模式" : "专注模式"}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={resetPosition}>
            <ArrowDownRight className="size-3" />
            回到右下角
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={hideMascot}>
            <EyeOff className="size-3" />
            隐藏鲁姆
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* 心情气泡：非模态提示（role=status），只有一句话、没有任何按钮——
          它是宠物，不是第二个输入框。5s 自动收起，悬停/聚焦暂停。
          遮罩铺满视口负责点空白处关闭，Esc 也有出口。 */}
      {bubbleOpen ? (
        <>
          <button
            type="button"
            aria-label="关闭气泡"
            onClick={closeBubble}
            onPointerDown={(e) => e.stopPropagation()}
            className="fixed inset-0 z-10 cursor-default"
          />
          <div
            role="status"
            aria-live="polite"
            aria-label="鲁姆的心情气泡"
            onPointerDown={(e) => e.stopPropagation()}
            className="bar-surface absolute right-0 z-20 w-48 rounded-xl border border-border px-3 py-2 text-center shadow-panel"
            style={
              bubbleBelow ? { top: "100%", marginTop: 8 } : { bottom: "100%", marginBottom: 8 }
            }
          >
            <p className="text-xs font-medium text-foreground">{bubbleLine}</p>
          </div>
        </>
      ) : null}

      {/* 可聚焦的摸摸头目标：外层 div 负责拖拽手势，内层承载键盘与焦点环。 */}
      <div
        role="button"
        tabIndex={0}
        aria-label="鲁姆（Lum）"
        onKeyDown={onDockKeyDown}
        style={
          returnAnim
            ? {
                transform: `translateY(${returnAnim.translateY}px) rotate(${returnAnim.rotate}deg) scale(${returnAnim.scaleX}, ${returnAnim.scaleY})`,
              }
            : dragging
              ? { transform: `translateY(-3px) rotate(${dragTilt}deg) scale(1.03)` }
              : undefined
        }
        className={cn(
          "relative h-full w-full rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background",
          dragging
            ? "mascot-dragging mascot-grabbing"
            : returnAnim
              ? "mascot-returning"
              : "mascot-grab",
        )}
      >
        {/* 四层 transform 各司其职：
            脉冲（块定型）→ 摸摸头压缩回弹 → 状态微动效（globals.css）→
            视线跟随 → 眨眼压扁。图片层做 150ms 交叉淡入，无入场缩放。 */}
        <div className={pulseAnim ?? undefined}>
          <div className={petAnim ? "mascot-pet" : undefined} style={{ width: size, height: size }}>
            <div className={cn("mascot-figure", STATE_ANIM[effective])} style={{ width: size, height: size }}>
              <div
                className="mascot-gaze"
                style={{ transform: `translate3d(${gaze.x}px, ${gaze.y}px, 0)` }}
              >
                <div
                  className={blink ? "mascot-blink" : undefined}
                  style={{ width: size, height: size, position: "relative" }}
                >
                  {previous && previous !== shown ? (
                    <Image
                      key={`prev-${previous}`}
                      src={STATE_ART[previous]}
                      alt=""
                      width={size}
                      height={size}
                      unoptimized
                      draggable={false}
                      className="mascot-fade-out pointer-events-none absolute inset-0 h-full w-full object-contain"
                      style={{ imageRendering: "pixelated", filter: silkFilter }}
                    />
                  ) : null}
                  <Image
                    key={shown}
                    src={STATE_ART[shown]}
                    alt=""
                    width={size}
                    height={size}
                    unoptimized
                    draggable={false}
                    className="mascot-fade-in pointer-events-none absolute inset-0 h-full w-full object-contain"
                    style={{ imageRendering: "pixelated", filter: silkFilter }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
