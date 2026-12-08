"use client";

import { useEffect, useRef } from "react";

import { APPEARANCE_CHANGE_EVENT } from "@/lib/theme/tokens";

/**
 * 首页织机场（P5）：Canvas 2D 的"正在运转的织机"。
 *
 * 画面即隐喻——这台机器就是 Loom 干的事：
 *   - 经线（竖）是尚未被组织起来的上下文；纬线（横）是一条条对话；
 *   - 梭子沿纬线往复（线色随主题色板换装），把对话一行行织进布面；
 *     织好的行渐显、旧行渐隐，布面永远在"生长"——对应知识越用越厚；
 *   - 指针靠近时，附近的经线被拨动、随后回弹（阻尼弹簧），
 *     提示"这里可以上手"。
 *
 * 三条纪律（与 WikiGraph 同口径）：
 *   1. 颜色一律运行时读主题变量（--thread / --warp / --cloth-line），
 *      Canvas 吃不了 CSS var：明暗切换靠 class MutationObserver、色板切换靠
 *      APPEARANCE_CHANGE_EVENT，两者都重取变量重绘；
 *   2. `prefers-reduced-motion` 下不跑动画，画一帧静态布面；
 *   3. 离屏（IntersectionObserver）或标签页隐藏时暂停 RAF。
 */

type Palette = {
  thread: string;
  threadSoft: string;
  warp: string;
  line: string;
  glow: string;
};

/** computed style 里的 "36 82% 40%" 分量串 → 可画的 hsl()。 */
function hsl(raw: string, alpha = 1): string {
  const v = raw.trim();
  return v ? `hsl(${v} / ${alpha})` : `hsl(36 82% 40% / ${alpha})`;
}

function readPalette(): Palette {
  const cs = getComputedStyle(document.documentElement);
  const read = (name: string) => cs.getPropertyValue(name);
  return {
    thread: hsl(read("--thread"), 0.95),
    threadSoft: hsl(read("--thread"), 0.35),
    warp: hsl(read("--warp"), 0.55),
    line: hsl(read("--cloth-line"), 0.4),
    glow: hsl(read("--thread"), 0.18),
  };
}

const ROW_MS = 1100; // 织完一行的时间
const BAND = 13; // 布面保留的行数（再旧就淡出）
const WARP_GAP = 26; // 经线间距

export function LoomHero() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let palette = readPalette();
    let W = 0;
    let H = 0;
    let rows = 10;
    let warpCount = 20;

    // 指针状态：进入画布才生效，离开后位移缓慢回弹到 0。
    const pointer = { x: -1, y: -1, active: false };
    let disp: number[] = []; // 每根经线的横向位移

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = Math.max(1, Math.floor(rect.width));
      H = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(W * dpr);
      canvas.height = Math.floor(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      rows = Math.max(6, Math.floor(H / 15));
      warpCount = Math.max(10, Math.floor(W / WARP_GAP) + 1);
      disp = new Array(warpCount).fill(0);
      drawStatic();
    };

    const warpX = (i: number) => 8 + (i * (W - 16)) / Math.max(1, warpCount - 1);
    const rowY = (r: number) => 8 + (r * (H - 16)) / Math.max(1, rows - 1);

    /** 画一帧。t=null 表示静态帧（reduced-motion）。 */
    const draw = (t: number | null) => {
      ctx.clearRect(0, 0, W, H);

      const rowH = (H - 16) / Math.max(1, rows - 1);
      const current = t === null ? rows - 1 : Math.floor(t / ROW_MS) % rows;
      const frac = t === null ? 1 : (t / ROW_MS) % 1;

      // 1) 布面：最近 BAND 行按"年龄"渐显渐隐。
      for (let r = 0; r < rows; r++) {
        const age = (current - r + rows) % rows;
        if (age >= BAND) continue;
        const alpha = t === null ? 0.3 : (1 - age / BAND) * 0.55;
        const y = rowY(r);
        // 横纬
        ctx.strokeStyle = palette.thread;
        ctx.globalAlpha = alpha * 0.35;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(8, y);
        ctx.lineTo(W - 8, y);
        ctx.stroke();
        // 布面细密纹（每行内部再补两条浅纬，像打纬后的密实感）
        ctx.strokeStyle = palette.line;
        ctx.globalAlpha = alpha * 0.5;
        for (const off of [-0.33, 0.33]) {
          ctx.beginPath();
          ctx.moveTo(8, y + rowH * off);
          ctx.lineTo(W - 8, y + rowH * off);
          ctx.stroke();
        }
      }

      // 2) 经线：被指针拨动的横向弯折（二次曲线，控制点在中点附近）。
      ctx.globalAlpha = 1;
      for (let i = 0; i < warpCount; i++) {
        const x = warpX(i);
        const d = disp[i];
        const y0 = 0;
        const y1 = H;
        ctx.strokeStyle = palette.warp;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y0);
        if (Math.abs(d) > 0.05 && pointer.y >= 0) {
          ctx.quadraticCurveTo(x + d * 1.7, pointer.y, x, y1);
        } else {
          ctx.lineTo(x, y1);
        }
        ctx.stroke();
      }

      // 3) 正在织的这一行：梭子身后的线已被"打进"布面，用金线强调。
      if (t !== null) {
        const rowP = current;
        const y = rowY(rowP);
        const dir = Math.floor(t / ROW_MS) % 2 === 0 ? 1 : -1;
        const eased = frac < 0.5 ? 2 * frac * frac : 1 - Math.pow(-2 * frac + 2, 2) / 2;
        const sx = dir === 1 ? 8 + eased * (W - 16) : W - 8 - eased * (W - 16);

        // 已织过的部分
        ctx.strokeStyle = palette.thread;
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(dir === 1 ? 8 : W - 8, y);
        ctx.lineTo(sx, y);
        ctx.stroke();

        // 梭子：一枚带光晕的小扁胶囊
        ctx.globalAlpha = 1;
        ctx.shadowColor = palette.thread;
        ctx.shadowBlur = 16;
        ctx.fillStyle = palette.thread;
        const shX = sx - 16;
        const shY = y - 4.5;
        ctx.beginPath();
        ctx.roundRect(shX, shY, 32, 9, 4.5);
        ctx.fill();
        ctx.shadowBlur = 0;

        // 梭尖引线：从梭子向前延伸的一缕细线（正在被"拉"的纬线）
        ctx.strokeStyle = palette.threadSoft;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(dir === 1 ? sx + 16 : sx - 16, y);
        ctx.lineTo(dir === 1 ? W - 8 : 8, y);
        ctx.stroke();

        // 指针附近最近的经线亮一下（梭口提示）
        if (pointer.active) {
          const near = Math.round(((pointer.x - 8) / Math.max(1, W - 16)) * (warpCount - 1));
          if (near >= 0 && near < warpCount) {
            ctx.strokeStyle = palette.thread;
            ctx.globalAlpha = 0.5;
            ctx.beginPath();
            ctx.moveTo(warpX(near), 0);
            ctx.lineTo(warpX(near), H);
            ctx.stroke();
          }
        }
      }

      ctx.globalAlpha = 1;
    };

    const drawStatic = () => draw(null);

    // 动画循环：位移弹簧每帧逼近目标。
    let raf = 0;
    let running = false;
    let start = 0;

    const tick = (now: number) => {
      if (!running) return;
      const t = now - start;

      for (let i = 0; i < warpCount; i++) {
        let target = 0;
        if (pointer.active) {
          const dx = warpX(i) - pointer.x;
          const falloff = Math.exp(-(dx * dx) / (2 * 62 * 62));
          target = Math.sign(dx || 1) * falloff * 9;
        }
        // 弹簧回位：位移以指数逼近目标，指针离开后自然回弹。
        disp[i] += (target - disp[i]) * (pointer.active ? 0.16 : 0.07);
      }

      draw(t);
      raf = requestAnimationFrame(tick);
    };

    const play = () => {
      if (running || reduced) return;
      running = true;
      start = performance.now();
      raf = requestAnimationFrame(tick);
    };
    const pause = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    resize();

    // 尺寸 / 主题变化都要重取重绘（静态帧路径同样需要）。
    // 明暗切换改 html class；色板切换只换 style 标签内容 → 监听 AppearanceSync 的事件。
    const refreshPalette = () => {
      palette = readPalette();
      if (!running) drawStatic();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const mo = new MutationObserver(refreshPalette);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener(APPEARANCE_CHANGE_EVENT, refreshPalette);

    if (reduced) {
      return () => {
        ro.disconnect();
        mo.disconnect();
        window.removeEventListener(APPEARANCE_CHANGE_EVENT, refreshPalette);
      };
    }

    // 进出视口 / 标签页可见性 → 起停。
    const io = new IntersectionObserver(
      ([entry]) => (entry.isIntersecting ? play() : pause()),
      { threshold: 0.05 },
    );
    io.observe(canvas);

    const onVisibility = () => (document.hidden ? pause() : play());
    document.addEventListener("visibilitychange", onVisibility);

    const onMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
      pointer.active = true;
    };
    const onLeave = () => {
      pointer.active = false;
      pointer.y = -1;
    };
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);

    return () => {
      pause();
      io.disconnect();
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener(APPEARANCE_CHANGE_EVENT, refreshPalette);
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="h-[300px] w-full touch-none md:h-[360px]"
    />
  );
}
