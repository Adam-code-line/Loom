"use client";

import { useEffect, useRef } from "react";

import {
  landing,
  type WeaveDemoLink,
  type WeaveDemoNode,
} from "@/content/landing";
import { APPEARANCE_CHANGE_EVENT } from "@/lib/theme/tokens";

/**
 * 知识织锦（P5）：用演示数据画一张"布面上的知识"。
 *
 * 这是图谱页（/docs/graph）的橱窗版：节点是文档 / 主题页，边是三种真实关联
 * （引用 / 共同标签 / 语义相似）。悬停一颗线头，它连着的线会亮起、其余变暗——
 * 想说明的事只有一件：「相关文档不是列表，是布面上连着的线」（理念③）。
 *
 * 数据是演示用的（landing.weave），不冒充真实库；真正的图谱在 /docs/graph。
 * 颜色全部读 --chart-* 主题变量；reduced-motion 下只画静态帧。
 */

const KIND_VAR: Record<WeaveDemoNode["kind"], string> = {
  synthesis: "--chart-1",
  index: "--chart-3",
  doc: "--chart-4",
  draft: "--chart-5",
};

const LINK_VAR: Record<WeaveDemoLink["type"], string> = {
  cite: "--chart-2",
  tag: "--chart-axis",
  similar: "--chart-grid",
};

function hsl(raw: string, alpha = 1): string {
  const v = raw.trim();
  return v ? `hsl(${v} / ${alpha})` : `hsl(222 12% 55% / ${alpha})`;
}

interface Colors {
  node: Record<WeaveDemoNode["kind"], string>;
  cite: string;
  tag: string;
  similar: string;
  label: string;
}

function readColors(): Colors {
  const cs = getComputedStyle(document.documentElement);
  const read = (name: string) => cs.getPropertyValue(name);
  return {
    node: {
      synthesis: hsl(read(KIND_VAR.synthesis), 1),
      index: hsl(read(KIND_VAR.index), 1),
      doc: hsl(read(KIND_VAR.doc), 1),
      draft: hsl(read(KIND_VAR.draft), 1),
    },
    cite: hsl(read(LINK_VAR.cite), 0.85),
    tag: hsl(read(LINK_VAR.tag), 0.5),
    similar: hsl(read(LINK_VAR.similar), 0.7),
    label: hsl(read("--chart-axis"), 0.9),
  };
}

const RADIUS: Record<WeaveDemoNode["kind"], number> = {
  synthesis: 6.5,
  index: 5.5,
  doc: 4.5,
  draft: 4,
};

export function KnowledgeWeave() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const nodes = landing.weave.nodes;
  const links = landing.weave.links;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let colors = readColors();
    let W = 0;
    let H = 0;
    let hovered: string | null = null;
    let raf = 0;
    let running = false;
    let start = 0;

    // 邻接表：悬停高亮用（边无向）。
    const neighbors = new Map<string, Set<string>>();
    for (const n of nodes) neighbors.set(n.id, new Set());
    for (const l of links) {
      neighbors.get(l.source)?.add(l.target);
      neighbors.get(l.target)?.add(l.source);
    }

    // 每颗节点一个呼吸相位（位置轻浮动，静态帧为 0）。
    const phases = new Map(nodes.map((n, i) => [n.id, (i * 1.7) % (Math.PI * 2)]));

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = Math.max(1, Math.floor(rect.width));
      H = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(W * dpr);
      canvas.height = Math.floor(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(0);
    };

    const draw = (t: number) => {
      ctx.clearRect(0, 0, W, H);

      const focus = hovered ? neighbors.get(hovered) ?? new Set<string>() : null;
      const isLit = (id: string) =>
        !focus || id === hovered || focus.has(id);

      const drift = (n: WeaveDemoNode): [number, number] => {
        const p = phases.get(n.id) ?? 0;
        const ax = reduced ? 0 : Math.sin(t / 2600 + p) * 2.2;
        const ay = reduced ? 0 : Math.cos(t / 3100 + p) * 2.2;
        return [n.x * W + ax, n.y * H + ay];
      };

      // 1) 边：按类型区分线型；悬停时未连着的边退到几乎看不见。
      for (const l of links) {
        const a = nodes.find((n) => n.id === l.source);
        const b = nodes.find((n) => n.id === l.target);
        if (!a || !b) continue;
        const [ax, ay] = drift(a);
        const [bx, by] = drift(b);
        const lit =
          !focus ||
          (l.source === hovered) ||
          (l.target === hovered) ||
          (focus.has(l.source) && focus.has(l.target));
        ctx.globalAlpha = lit ? 1 : 0.08;
        ctx.strokeStyle =
          l.type === "cite" ? colors.cite : l.type === "tag" ? colors.tag : colors.similar;
        ctx.lineWidth = l.type === "cite" ? 1.3 : 1;
        ctx.setLineDash(
          l.type === "tag" ? [4, 4] : l.type === "similar" ? [1, 3] : [],
        );
        ctx.beginPath();
        // 轻微弧线，像布面上被拉动的线而不是直尺画的。
        const mx = (ax + bx) / 2 + (by - ay) * 0.08;
        const my = (ay + by) / 2 - (bx - ax) * 0.08;
        ctx.moveTo(ax, ay);
        ctx.quadraticCurveTo(mx, my, bx, by);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // 2) 节点 + 标签。
      for (const n of nodes) {
        const [x, y] = drift(n);
        const lit = isLit(n.id);
        ctx.globalAlpha = lit ? 1 : 0.15;
        if (n.kind === "synthesis") {
          ctx.shadowColor = colors.node.synthesis;
          ctx.shadowBlur = 12;
        }
        ctx.fillStyle = colors.node[n.kind];
        ctx.beginPath();
        ctx.arc(x, y, RADIUS[n.kind] + (n.id === hovered ? 1.5 : 0), 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;

        ctx.fillStyle = colors.label;
        ctx.font = "10px Inter, ui-sans-serif, system-ui, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(n.label, x + RADIUS[n.kind] + 5, y);
      }
      ctx.globalAlpha = 1;
    };

    const tick = (now: number) => {
      if (!running) return;
      draw(now - start);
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
      draw(0);
    };

    resize();

    // 明暗切换改 html class；色板切换只换 style 标签内容 → 监听 AppearanceSync 的事件。
    const refreshColors = () => {
      colors = readColors();
      if (!running) draw(0);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const mo = new MutationObserver(refreshColors);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener(APPEARANCE_CHANGE_EVENT, refreshColors);

    const io = new IntersectionObserver(
      ([entry]) => (entry.isIntersecting ? play() : pause()),
      { threshold: 0.05 },
    );
    io.observe(canvas);

    const onVisibility = () => (document.hidden ? pause() : play());
    document.addEventListener("visibilitychange", onVisibility);

    const onMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      let best: string | null = null;
      let bestD = 20 * 20; // 命中半径 20px
      for (const n of nodes) {
        const dx = n.x * W - px;
        const dy = n.y * H - py;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = n.id;
        }
      }
      if (best !== hovered) {
        hovered = best;
        canvas.style.cursor = best ? "pointer" : "default";
        if (!running) draw(0);
      }
    };
    const onLeave = () => {
      if (hovered !== null) {
        hovered = null;
        if (!running) draw(0);
      }
    };
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);

    return () => {
      pause();
      io.disconnect();
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener(APPEARANCE_CHANGE_EVENT, refreshColors);
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
    };
  }, [nodes, links]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      className="h-[320px] w-full touch-none md:h-[420px]"
    />
  );
}
