"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Boxes, Loader2 } from "lucide-react";

import type { GraphLink, GraphNode, WikiGraph as GraphData } from "@/lib/wiki/graph";
import { WIKI_SEED_PROMPTS } from "@/lib/wiki/seed-prompts";
import { RailMenuButton } from "@/components/layout/RailMenuButton";
import { LABEL_ALL_MAX } from "./graph-constants";

/**
 * 知识图谱视图（智库可感知方案 阶段二）：星系视角看自己的库。
 *
 * 数据来自 /api/wiki/graph——三种**真实派生**的边（引用 / 标签共现 / 语义相似），
 * 组件不造任何假数据。交互口径（方案 §四 D）：
 *   - 悬停：邻居高亮、其余降到 10% 透明度（"这份知识连着谁"一眼看懂——理念①）；
 *   - 点击：右侧抽屉打开文档卡（标题 / 形态 / 摘要 / 打开），**不跳页**（理念③）；
 *   - 星系模式：3D 分包惰性加载（three 不进首屏 bundle）。
 *
 * 颜色规范：节点色全部读 `--chart-*` 主题变量（theme/tokens.ts 是唯一来源）。
 * Canvas/WebGL 吃不了 CSS var，运行时读 computed style，明暗切换靠 MutationObserver。
 *
 * 小库观感（2026-12-01 排障）：库里只有两三篇时图谱天然"空"——边是真实派生的，
 * 没有关联就没连线。应对：小库全量标注 + 零连线提示条（告诉用户边从哪来、
 * 怎么长出来），而不是造假数据。
 */

const Graph2D = dynamic(() => import("./WikiGraph2D"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center text-muted-foreground">
      <Loader2 className="size-4 animate-spin" />
    </div>
  ),
});
const Graph3D = dynamic(() => import("./WikiGraph3D"), { ssr: false });

/** 节点形态 → 主题变量（图表灰阶里取，深浅模式自动翻转）。 */
const KIND_VAR: Record<GraphNode["kind"], string> = {
  synthesis: "--chart-1",
  index: "--chart-3",
  doc: "--chart-4",
  draft: "--chart-5",
};

export const KIND_LABEL: Record<GraphNode["kind"], string> = {
  synthesis: "主题页",
  index: "索引页",
  doc: "文档",
  draft: "草稿",
};

const LINK_VAR: Record<GraphLink["type"], string> = {
  // 双链（P3）：用户亲手写的关联，用最醒目的一档颜色（第一类边）。
  cite: "--chart-2",
  tag: "--chart-axis",
  similar: "--chart-grid",
  link: "--chart-1",
};

type GraphColors = Record<string, string>;

/** 把 computed style 读出的 HSL 分量串（"222 47% 11%"）包成可画色。 */
function hslVar(value: string): string {
  const v = value.trim();
  return v.includes("%") ? `hsl(${v})` : v || "#94A3B8";
}

/** 读当前主题下图谱要用的全部变量。 */
function readColors(): GraphColors {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => hslVar(style.getPropertyValue(name));
  return {
    ...Object.fromEntries(
      Object.entries(KIND_VAR).map(([kind, varName]) => [kind, read(varName)]),
    ),
    cite: read(LINK_VAR.cite),
    tag: read(LINK_VAR.tag),
    similar: read(LINK_VAR.similar),
    link: read(LINK_VAR.link),
    text: read("--chart-axis"),
  };
}

interface MutNode extends GraphNode {
  x?: number;
  y?: number;
  z?: number;
}

export function WikiGraph() {
  const [data, setData] = useState<GraphData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [mode, setMode] = useState<"2d" | "3d">("2d");
  const [colors, setColors] = useState<GraphColors | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  const wrapRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<{ zoomToFit: (ms?: number, px?: number) => void } | null>(null);

  // 取数：一次就够（图谱无实时性要求；整理完成后重新进入即刷新）。
  useEffect(() => {
    let alive = true;
    fetch("/api/wiki/graph")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(res.statusText))))
      .then((graph: GraphData) => {
        if (alive) setData(graph);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : "加载失败");
      });
    return () => {
      alive = false;
    };
  }, []);

  // 颜色随主题翻转：监听 <html> class（next-themes 的 class 策略）。
  useEffect(() => {
    const update = () => setColors(readColors());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  // 画布尺寸跟随容器（容器 flex-1，窗口/侧栏变化都要跟）。
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setSize({ w: Math.floor(rect.width), h: Math.floor(rect.height) });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 数据就绪后收敛一帧视野；首屏"绽放"来自力模拟的 alpha 衰减，不用额外做。
  useEffect(() => {
    if (data && data.nodes.length > 0 && size.w > 0) {
      const t = setTimeout(() => fgRef.current?.zoomToFit(400, 40), 600);
      return () => clearTimeout(t);
    }
  }, [data, size]);

  // reduced-motion：不做力模拟动画，节点摆上圆环静态呈现（可读性优先）。
  const reducedMotion = useMemo(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  // 力导向要可变节点对象：深拷贝一份；reduced-motion 时预摆圆环位置。
  const graphData = useMemo(() => {
    if (!data) return null;
    const clone = JSON.parse(JSON.stringify(data)) as {
      nodes: MutNode[];
      links: Array<GraphLink & Record<string, unknown>>;
    };
    if (reducedMotion) {
      const r = Math.min(size.w, size.h) / 3 || 200;
      clone.nodes.forEach((node, i) => {
        const angle = (i / Math.max(clone.nodes.length, 1)) * Math.PI * 2;
        node.x = Math.cos(angle) * r;
        node.y = Math.sin(angle) * r;
        node.z = 0;
      });
    }
    return clone;
  }, [data, reducedMotion, size.w, size.h]);

  // 悬停节点的邻居集合（只随悬停与数据变，不随画布帧重算）。
  const neighbors = useMemo(() => {
    if (!hovered || !data) return null;
    const set = new Set<string>([hovered]);
    for (const link of data.links) {
      if (link.source === hovered) set.add(link.target);
      if (link.target === hovered) set.add(link.source);
    }
    return set;
  }, [hovered, data]);

  const onSelect = useCallback(
    (node: { id?: string }) => {
      setSelected(data?.nodes.find((n) => n.id === node.id) ?? null);
    },
    [data],
  );

  const empty = data !== null && data.nodes.length === 0;
  const canRender = data !== null && !error && !empty && graphData && colors && size.w > 0;

  return (
    <div className="flex h-full flex-col">
      {/* 顶栏：返回 + 标题 + 星系模式开关 */}
      <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08]">
        <div className="mx-auto flex h-12 max-w-6xl items-center gap-3 px-4">
          <RailMenuButton />
          <Link
            href="/docs"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-3" />
            文档区
          </Link>
          <span className="text-sm font-medium text-foreground">知识图谱</span>
          {data ? (
            <span className="text-[11px] text-muted-foreground">
              {data.nodes.length} 篇 · {data.links.length} 条关联
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => setMode(mode === "2d" ? "3d" : "2d")}
            disabled={!data || data.nodes.length === 0}
            title="切换星系模式（WebGL 3D，首次切换才加载分包）"
            className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-foreground/12 bg-card px-2.5 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Boxes className="size-3.5" />
            {mode === "2d" ? "星系模式" : "回到平面"}
          </button>
        </div>
      </header>

      <div ref={wrapRef} className="relative min-h-0 flex-1">
        {/* 加载 / 出错 / 空库三态 */}
        {error ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            图谱没能载入：{error}
          </div>
        ) : empty ? (
          <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center px-6 text-center">
            <Boxes className="size-6 text-muted-foreground" />
            <p className="mt-3 text-sm text-muted-foreground">
              库还是空的——整理第一篇主题页，星系就亮起来。
            </p>
            <div className="mt-5 grid w-full grid-cols-1 gap-2">
              {WIKI_SEED_PROMPTS.map((seed) => (
                <Link
                  key={seed.title}
                  href={`/c/new?q=${encodeURIComponent(seed.prompt)}`}
                  className="rounded-xl border border-foreground/10 bg-card px-4 py-2.5 text-left text-sm shadow-panel transition hover:border-foreground/25 hover:shadow-panel-lg"
                >
                  {seed.title}
                </Link>
              ))}
            </div>
          </div>
        ) : mode === "3d" && canRender ? (
          <Graph3D
            width={size.w}
            height={size.h}
            graphData={graphData}
            colors={colors}
            onNodeClick={onSelect}
            onBackgroundClick={() => setSelected(null)}
            bindRef={(ref) => {
              fgRef.current = ref;
            }}
          />
        ) : mode === "2d" && canRender ? (
          <Graph2D
            ref={fgRef}
            width={size.w}
            height={size.h}
            graphData={graphData}
            colors={colors}
            neighbors={neighbors}
            showAllLabels={(data?.nodes.length ?? 0) <= LABEL_ALL_MAX}
            hovered={hovered}
            reducedMotion={reducedMotion}
            onNodeClick={onSelect}
            onBackgroundClick={() => setSelected(null)}
            onNodeHover={(node: { id?: string } | null) => setHovered(node?.id ?? null)}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
          </div>
        )}

        {/* 零连线提示条：边是真实派生的，小库没有关联是常态——但不说清楚
            "边从哪来"，用户只会觉得"图谱什么都没有"。 */}
        {canRender && data?.links.length === 0 ? (
          <div className="pointer-events-none absolute left-1/2 top-3 z-10 -translate-x-1/2 rounded-lg border border-foreground/10 bg-background/85 px-3 py-2 text-center text-[11px] leading-relaxed text-muted-foreground backdrop-blur">
            这几篇之间还没有连线。图谱的边来自三种真实关联：
            <br />
            整理时<b className="text-foreground">引用</b>其它文档 · 给文档打
            <b className="text-foreground">共同标签</b> · 摘要
            <b className="text-foreground">语义相似</b>
            <br />
            <span className="opacity-70">
              随便做其中一件，回到这里就能看见边长出来。
            </span>
          </div>
        ) : null}

        {/* 图例：左下角常驻（看懂颜色映射是理念①的底线） */}
        {colors && canRender ? (
          <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-foreground/10 bg-background/80 px-3 py-1.5 text-[10px] text-muted-foreground backdrop-blur">
            {(Object.keys(KIND_LABEL) as Array<GraphNode["kind"]>).map((kind) => (
              <span key={kind} className="inline-flex items-center gap-1">
                <span
                  className="inline-block size-2 rounded-full"
                  style={{ background: colors[kind] }}
                />
                {KIND_LABEL[kind]}
              </span>
            ))}
            <span>— 引用</span>
            <span>- - 标签</span>
            <span>··· 相似</span>
            <span className="text-foreground/80">⇢ 双链</span>
          </div>
        ) : null}

        {/* 文档抽屉：点击节点滑出，不跳页（理念③） */}
        {selected ? (
          <aside className="absolute right-3 top-3 z-20 w-72 rounded-xl border border-foreground/10 bg-card p-4 shadow-panel-lg">
            <div className="flex items-center justify-between gap-2">
              <span className="rounded border border-foreground/15 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                {KIND_LABEL[selected.kind]}
              </span>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                关闭
              </button>
            </div>
            <h3 className="mt-2 text-sm font-semibold leading-snug text-foreground">
              {selected.title}
            </h3>
            {selected.summary ? (
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                {selected.summary}
              </p>
            ) : null}
            <Link
              href={`/docs/${selected.id}`}
              className="mt-3 inline-flex items-center gap-1 rounded-md bg-foreground px-2.5 py-1 text-[11px] font-medium text-background transition hover:opacity-90"
            >
              打开文档
            </Link>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
