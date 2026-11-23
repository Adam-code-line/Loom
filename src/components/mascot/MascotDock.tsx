"use client";

import { EyeOff, Moon } from "lucide-react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type PointerEvent } from "react";

import { mascotSend, useMascotStore } from "@/lib/mascot/store";
import { STATE_ANIM, STATE_ART, type MascotState } from "@/lib/mascot/sprite";

/**
 * 鲁姆的右下角 dock（方案 §4）。
 *
 * P0 只做三件事：按状态换图、可拖拽并记住位置、鼠标悬停给两个小开关
 * （专注 / 隐藏）。气泡追问、视线跟随、块感知是 P1/P2。
 *
 * 分享页 /p/* 与登录页不渲染——分享页是给别人看的只读快照，登录页没有对话，
 * 都不该出现一只正在"想事情"的宠物。
 */

const SIZE = 96;
const FOCUS_SIZE = 44;
const EDGE = 8;

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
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
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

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
      mascotSend("WAKE");
    };
    window.addEventListener("pointerdown", onActivity);
    window.addEventListener("keydown", onActivity);
    return () => {
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
    };
  }, []);

  // 窗口变小后把记忆位置拉回可视区，否则宠物会"消失"在屏幕外。
  useEffect(() => {
    const onResize = () => {
      const p = useMascotStore.getState().position;
      if (!p) return;
      const size = focusMode ? FOCUS_SIZE : SIZE;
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

  const size = focusMode ? FOCUS_SIZE : SIZE;
  const effective: MascotState =
    focusMode && status !== "celebrating" && status !== "error" ? "sleeping" : status;
  const pos = livePos ?? position;

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    dragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    setLivePos({
      x: clamp(e.clientX - dragRef.current.dx, EDGE, window.innerWidth - size - EDGE),
      y: clamp(e.clientY - dragRef.current.dy, EDGE, window.innerHeight - size - EDGE),
    });
  }

  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (livePos) setPosition(livePos);
    setLivePos(null);
    e.currentTarget.releasePointerCapture(e.pointerId);
  }

  return (
    <div
      data-testid="mascot-dock"
      aria-label="鲁姆（Lum）"
      title="鲁姆（Lum）· 拖动可挪位置"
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
          className="bar-surface absolute -top-8 right-0 flex items-center gap-1 rounded-full border border-border px-1.5 py-1 shadow-panel"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            title={focusMode ? "退出专注模式" : "专注模式（安静小头像）"}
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

      {/* key 让换状态时重新播一次淡入；微动效由 globals.css 的 mascot-* 提供 */}
      <div
        key={effective}
        className={`mascot-appear ${STATE_ANIM[effective]}`}
        style={{ width: size, height: size }}
      >
        <Image
          src={STATE_ART[effective]}
          alt=""
          width={size}
          height={size}
          draggable={false}
          className="pointer-events-none h-full w-full object-contain"
          style={{ imageRendering: "pixelated" }}
        />
      </div>
    </div>
  );
}
