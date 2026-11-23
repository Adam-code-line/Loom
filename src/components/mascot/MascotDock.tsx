"use client";

import { EyeOff, Moon } from "lucide-react";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type PointerEvent } from "react";

import { APPEARANCE_SCOPE, usePref } from "@/lib/preferences/store";
import { useMascotStore } from "@/lib/mascot/store";
import { mascotSilkFilter, STATE_ANIM, STATE_ART, type MascotState } from "@/lib/mascot/sprite";

/**
 * 鲁姆的右下角 dock（方案 §4）。
 *
 * P0：按状态换图、可拖拽并记住位置、悬停给专注/隐藏开关。
 * P1：视线跟随（整只朝鼠标方向挪 1~3px）、随机眨眼、点击弹出追问气泡——
 *     气泡里的追问走 store 的 followup 通道，由 ChatPanel 消费成输入框草稿，
 *     **填入不发送**（与块追问同一纪律：发不发、发什么都由用户确认）。
 *
 * 分享页 /p/* 与登录页不渲染——分享页是给别人看的只读快照，登录页没有对话，
 * 都不该出现一只正在"想事情"的宠物。
 */

const SIZE = 96;
const EDGE = 8;
/** 视线跟随的最大位移（px）：低频小事，动多了就成跟踪狂了。 */
const GAZE_MAX = 3;
/** 按下到抬起位移小于它算"点击"（开气泡），超过算拖拽。 */
const CLICK_SLOP = 6;

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

/** 气泡里的一句话：按当前状态挑，文案对齐"织布"隐喻。 */
const BUBBLE_LINE: Record<MascotState, string> = {
  idle: "有什么想织的？点一条我来拟草稿。",
  thinking: "让我想想……马上开工。",
  weaving: "正在织这一针，别急。",
  celebrating: "布收好了！去看看文档？",
  error: "丝断了……再试一次？",
  sleeping: "Zzz（点我一下就醒）",
  listening: "你在写什么？我在看。",
};

/** 追问 chips：不依赖当前对话上下文的通用追问（复用当前会话，不另开）。 */
const FOLLOWUPS: readonly string[] = [
  "把关键点展开讲讲",
  "换个更简单的方式解释",
  "整理成一份可执行的步骤清单",
];

export function MascotDock() {
  const pathname = usePathname();
  const router = useRouter();
  const status = useMascotStore((s) => s.status);
  const position = useMascotStore((s) => s.position);
  const focusMode = useMascotStore((s) => s.focusMode);
  const hidden = useMascotStore((s) => s.hidden);
  const askFollowup = useMascotStore((s) => s.askFollowup);
  const setPosition = useMascotStore((s) => s.setPosition);
  const setFocusMode = useMascotStore((s) => s.setFocusMode);
  const setHidden = useMascotStore((s) => s.setHidden);

  const [hovered, setHovered] = useState(false);
  const [livePos, setLivePos] = useState<{ x: number; y: number } | null>(null);
  const [gaze, setGaze] = useState({ x: 0, y: 0 });
  const [blink, setBlink] = useState(false);
  const [bubbleOpen, setBubbleOpen] = useState(false);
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

  // 丝线跟随色板（P2）：偏好 hydrate 前 appearance 是 undefined → 原生品牌蓝。
  const appearance = usePref(APPEARANCE_SCOPE);
  const silkFilter = mascotSilkFilter(appearance?.palette as string | undefined);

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
    // 位移极小 = 点击（不是拖拽）：开/关追问气泡。
    if (drag.moved < CLICK_SLOP) setBubbleOpen((v) => !v);
  }

  return (
    <div
      ref={dockRef}
      data-testid="mascot-dock"
      aria-label="鲁姆（Lum）"
      title="鲁姆（Lum）· 点击对话，拖动挪位置"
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

      {/* 追问气泡：遮罩铺满视口负责点空白处关闭，Esc 也有出口（P1） */}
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
            aria-label="鲁姆的追问气泡"
            className="bar-surface absolute right-0 z-20 w-60 rounded-xl border border-border p-3 shadow-panel"
            style={
              bubbleBelow ? { top: "100%", marginTop: 8 } : { bottom: "100%", marginBottom: 8 }
            }
          >
            <p className="text-xs font-medium text-foreground">{BUBBLE_LINE[effective]}</p>
            <div className="mt-2 flex flex-col gap-1">
              {FOLLOWUPS.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="rounded-md border border-foreground/10 bg-card px-2 py-1.5 text-left text-[11px] text-muted-foreground transition hover:border-foreground/25 hover:text-foreground"
                  onClick={() => {
                    askFollowup(q);
                    setBubbleOpen(false);
                    // 追问只有对话页的 ChatPanel 会消费：不在 /c/* 时先写入
                    // store（跨路由存活），再跳到新对话——ChatPanel 挂载后
                    // 消费 followup 填进输入框等用户确认（不自动发送）。
                    if (!pathname.startsWith("/c/")) router.push("/c/new");
                  }}
                >
                  {q}
                </button>
              ))}
            </div>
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
