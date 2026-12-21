"use client";

import { EyeOff, Moon } from "lucide-react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type PointerEvent } from "react";

import { APPEARANCE_SCOPE, usePref } from "@/lib/preferences/store";
import { useMascotStore } from "@/lib/mascot/store";
import { mascotSilkFilter, STATE_ANIM, STATE_ART, type MascotState } from "@/lib/mascot/sprite";
import { DEFAULT_PALETTE_ID } from "@/lib/theme/tokens";

/**
 * 鲁姆的右下角 dock（方案 §4）。
 *
 * P0：按状态换图、可拖拽并记住位置、悬停给专注/隐藏开关。
 * P1：视线跟随（整只朝鼠标方向挪 1~3px）、随机眨眼、点击弹出气泡。
 * 2026-11-28：气泡里的预设追问词已删除（用户反馈"没什么用"）——鲁姆不再
 *     承担对话功能，点击只冒一句随机心情短句，它是陪伴用的电子宠物。
 *
 * 分享页 /p/* 与登录页不渲染——分享页是给别人看的只读快照，登录页没有对话，
 * 都不该出现一只正在"想事情"的宠物。
 */

const SIZE = 96;
const EDGE = 8;
/** 视线跟随的最大位移（px）：低频小事，动多了就成跟踪狂了。 */
const GAZE_MAX = 3;
/** 按下到抬起位移小于它算"点击"（摸摸头），超过算拖拽。 */
const CLICK_SLOP = 6;

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

/** 心情短句：纯情绪表达，不指向任何功能。每次点击随机挑一句（不连着重复）。 */
const MOOD_LINES: readonly string[] = [
  "嗯？我在呀。",
  "被摸到啦，好痒。",
  "今天也在认真发呆。",
  "你忙你的，我看着。",
  "这个小角落挺舒服的。",
  "呼——伸个懒腰。",
  "丝线有点打结……",
  "打个哈欠，继续陪你。",
];

function pickMoodLine(prev: string | null): string {
  const pool = MOOD_LINES.filter((line) => line !== prev);
  return pool[Math.floor(Math.random() * pool.length)];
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

  const [hovered, setHovered] = useState(false);
  const [livePos, setLivePos] = useState<{ x: number; y: number } | null>(null);
  const [gaze, setGaze] = useState({ x: 0, y: 0 });
  const [blink, setBlink] = useState(false);
  const [bubbleOpen, setBubbleOpen] = useState(false);
  const [bubbleLine, setBubbleLine] = useState<string | null>(null);
  const [pulseAnim, setPulseAnim] = useState<string | null>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number; moved: number } | null>(null);
  const gazeRafRef = useRef(0);

  // skipHydration 的配套动作：只在客户端挂载后读 localStorage（§7）。
  useEffect(() => {
    void useMascotStore.persist.rehydrate();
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

  // 视线跟随：整只往鼠标方向挪一点点，rAF 节流；专注模式与减少动效下不动。
  useEffect(() => {
    if (focusMode) return;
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
  }, [focusMode]);

  // 眨眼：2.8~6s 随机一次的快速压扁。睡觉/专注/隐藏时不眨（睡着不打扰）。
  useEffect(() => {
    if (focusMode || status === "sleeping") return;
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
  }, [focusMode, status]);

  // 气泡开着时 Esc 关闭（与 DocShare / InsertBlockMenu 同一规矩）。
  useEffect(() => {
    if (!bubbleOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setBubbleOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bubbleOpen]);

  // 块感知脉冲（P2）：store 里每来一个新脉冲就播对应的一次性动画，
  // 播完自动摘掉 class。专注模式下不打扰（鲁姆睡着，不数针脚）。
  const pulse = useMascotStore((s) => s.pulse);
  useEffect(() => {
    if (!pulse || focusMode) return;
    setPulseAnim(`mascot-pulse-${pulse.action}`);
    const t = setTimeout(() => setPulseAnim(null), 900);
    return () => clearTimeout(t);
  }, [pulse, focusMode]);

  // 丝线跟随色板（P2）：偏好 hydrate 前按站点默认色板（玄墨）换装——
  // 素材烤的是历史蓝 222，玄墨色相 220 → −2° + 压饱和，不能留"原生蓝"。
  const appearance = usePref(APPEARANCE_SCOPE);
  const paletteId =
    appearance && typeof appearance.palette === "string"
      ? appearance.palette
      : DEFAULT_PALETTE_ID;
  const silkFilter = mascotSilkFilter(paletteId);

  // 窗口变小后把记忆位置拉回可视区，否则宠物会"消失"在屏幕外。
  useEffect(() => {
    const onResize = () => {
      const p = useMascotStore.getState().position;
      if (!p) return;
      const size = SIZE;
      setPosition({
        x: clamp(p.x, EDGE, window.innerWidth - size - EDGE),
        y: clamp(p.y, EDGE, window.innerHeight - size - EDGE),
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [focusMode, setPosition]);

  const quiet = pathname.startsWith("/p/") || pathname.startsWith("/login");
  if (hidden || quiet) return null;

  // 专注模式不再缩小（用户反馈 96→44 差别太突兀）：它只是"安静下来"——
  // 平时睡成小茧、不眨眼不跟随视线，只在结茧/断丝时才动，尺寸保持一致。
  const size = SIZE;
  const effective: MascotState =
    focusMode && status !== "celebrating" && status !== "error" ? "sleeping" : status;
  const pos = livePos ?? position;
  // 拖到屏幕上半部时气泡翻到下面弹，免得飞出视口。
  const bubbleBelow = pos ? pos.y < 150 : false;

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    dragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top, moved: 0 };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    dragRef.current.moved += Math.abs(e.movementX) + Math.abs(e.movementY);
    setLivePos({
      x: clamp(e.clientX - dragRef.current.dx, EDGE, window.innerWidth - size - EDGE),
      y: clamp(e.clientY - dragRef.current.dy, EDGE, window.innerHeight - size - EDGE),
    });
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (livePos) setPosition(livePos);
    setLivePos(null);
    e.currentTarget.releasePointerCapture(e.pointerId);
    // 位移极小 = 摸摸头（不是拖拽）：冒一句随机心情短句，再点收起。
    if (drag.moved >= CLICK_SLOP) return;
    if (bubbleOpen) {
      setBubbleOpen(false);
    } else {
      setBubbleLine((prev) => pickMoodLine(prev));
      setBubbleOpen(true);
    }
  }

  return (
    <div
      ref={dockRef}
      data-testid="mascot-dock"
      aria-label="鲁姆（Lum）"
      title="鲁姆（Lum）· 点击摸摸，拖动挪位置"
      className="print:hidden fixed z-40 select-none touch-none"
      style={
        pos
          ? { left: pos.x, top: pos.y, width: size, height: size }
          : { right: 20, bottom: 20, width: size, height: size }
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* 悬停才出现的两个小开关；stopPropagation 防止按下时把 dock 拖走 */}
      {hovered ? (
        <div
          className="bar-surface absolute -top-8 right-0 z-20 flex items-center gap-1 rounded-full border border-border px-1.5 py-1 shadow-panel"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            title={focusMode ? "退出专注模式" : "专注模式（安静下来）"}
            aria-label={focusMode ? "退出专注模式" : "专注模式"}
            className="rounded-full p-1 text-muted-foreground transition hover:text-foreground"
            onClick={() => setFocusMode(!focusMode)}
          >
            <Moon className="size-3" />
          </button>
          <button
            type="button"
            title="隐藏鲁姆（可在设置里恢复）"
            aria-label="隐藏鲁姆"
            className="rounded-full p-1 text-muted-foreground transition hover:text-foreground"
            onClick={() => setHidden(true)}
          >
            <EyeOff className="size-3" />
          </button>
        </div>
      ) : null}

      {/* 心情气泡：遮罩铺满视口负责点空白处关闭，Esc 也有出口。
          只有一句话、没有任何按钮——它是宠物，不是第二个输入框。 */}
      {bubbleOpen ? (
        <>
          <button
            type="button"
            aria-label="关闭气泡"
            onClick={() => setBubbleOpen(false)}
            className="fixed inset-0 z-10 cursor-default"
          />
          <div
            role="dialog"
            aria-label="鲁姆的心情气泡"
            className="bar-surface absolute right-0 z-20 w-48 rounded-xl border border-border px-3 py-2 text-center shadow-panel"
            style={
              bubbleBelow ? { top: "100%", marginTop: 8 } : { bottom: "100%", marginBottom: 8 }
            }
          >
            <p className="text-xs font-medium text-foreground">{bubbleLine}</p>
          </div>
        </>
      ) : null}

      {/* key 让换状态时重新播一次淡入。四层 transform 各司其职：
          脉冲（块定型的一次性动画）→ 状态微动效（globals.css）→
          视线跟随 → 眨眼压扁。 */}
      <div className={pulseAnim ?? undefined}>
        <div
          key={effective}
          className={`mascot-appear ${STATE_ANIM[effective]}`}
          style={{ width: size, height: size }}
        >
          <div
            className="mascot-gaze"
            style={{ transform: `translate3d(${gaze.x}px, ${gaze.y}px, 0)` }}
          >
            <div className={blink ? "mascot-blink" : undefined} style={{ width: size, height: size }}>
              <Image
                src={STATE_ART[effective]}
                alt=""
                width={size}
                height={size}
                draggable={false}
                className="pointer-events-none h-full w-full object-contain"
                style={{ imageRendering: "pixelated", filter: silkFilter }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
