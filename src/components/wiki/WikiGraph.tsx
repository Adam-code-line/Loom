"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Boxes, Loader2 } from "lucide-react";

import { CompileTopicButton } from "@/components/wiki/CompileTopicButton";
import type {
  GraphLink,
  GraphLinkType,
  GraphNode,
  WikiGraph as GraphData,
} from "@/lib/wiki/graph";
import { WIKI_SEED_PROMPTS } from "@/lib/wiki/seed-prompts";
import { cssColor, DASHED_LINKS, isVirtualKind, LABEL_ALL_MAX, LINK_WIDTH } from "./graph-constants";

/**
 * 知识图谱视图（智库可感知方案 阶段二 + 主题视图与分层知识图谱方案 §五）。
 *
 * 两种视图：
 *   - **主题**（默认）：主题外层 + 文档内层，文档间边默认隐藏；
 *   - **文档层**：旧的文档平铺图，四类真实边全量显示。
 *
 * 数据来自 /api/wiki/graph，两种视图共用同一份派生口径；组件不造任何假数据。
 * 交互：悬停/点击主题只改透明度与标签，不重启力模拟；点击节点开抽屉，不跳页。
 * 图谱不挂常驻左栏：操作收进画布顶部的浮动工具条，`fromHref` 负责回到来源镜头。
 *
 * 颜色规范：节点色全部读 `--chart-*` 主题变量（theme/tokens.ts 是唯一来源）。
 * Canvas/WebGL 吃不了 CSS var，运行时读 computed style，明暗切换靠 MutationObserver。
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

type ViewMode = "topics" | "docs";

interface GraphResponse extends GraphData {
  view?: "topics";
  stats?: {
    topics: number;
    docs: number;
    pending: number;
    unfiled: number;
    links: number;
  };
}

/**
 * 节点形态 → 主题变量。图谱用自己的一套 `--graph-*`（不是 `--chart-*`）：
 * 图表色阶是顺序色阶，两端档在某一套模式下必然贴住画布底；图谱这套
 * 两套模式都整体落在画布底的反差侧（见 tokens.ts 的说明与守卫测试）。
 */
const KIND_VAR: Record<GraphNode["kind"], string> = {
  topic: "--graph-node-topic",
  synthesis: "--graph-node-topic",
  index: "--graph-node-index",
  doc: "--graph-node-doc",
  draft: "--graph-node-draft",
  pending: "--graph-node-virtual",
  unfiled: "--graph-node-virtual",
};

export const KIND_LABEL: Record<GraphNode["kind"], string> = {
  topic: "主题",
  synthesis: "主题页",
  index: "索引页",
  doc: "文档",
  draft: "草稿",
  pending: "待生成主题",
  unfiled: "未归档",
};

const LINK_VAR: Record<GraphLink["type"], string> = {
  cite: "--graph-edge-strong",
  tag: "--graph-edge-weak",
  similar: "--graph-edge-faint",
  link: "--graph-edge-flow",
  "member-strong": "--graph-edge-strong",
  "member-weak": "--graph-edge-weak",
  "topic-link": "--graph-edge-flow",
  "topic-shared-source": "--graph-edge-faint",
  "topic-shared-tag": "--graph-edge-faint",
  "unfiled-member": "--graph-edge-weak",
  "index-parent": "--graph-edge-weak",
};

/**
 * 图例条目：只列画布上真实画得出来的边。颜色/线型一致的一组边合并成一条
 * （组内每个类型各给一个样本），不再用箭头 / 点线 / 分支号这类画布上
 * 不存在的字形（守卫见 `verify/wiki-graph-legend.test.ts`）。
 */
interface EdgeLegendItem {
  types: GraphLinkType[];
  label: string;
}

/** 主题层真实边：来源 / 主题双链 / 弱归属 / 主题共享 / 索引层级。 */
const TOPIC_EDGE_LEGEND: EdgeLegendItem[] = [
  { types: ["member-strong"], label: "来源" },
  { types: ["topic-link"], label: "主题关联" },
  { types: ["member-weak", "unfiled-member"], label: "弱归属" },
  { types: ["topic-shared-source", "topic-shared-tag"], label: "共享" },
  { types: ["index-parent"], label: "索引层级" },
];

/** 文档层真实边：引用 / 标签 / 相似 / 双链。 */
const DOC_EDGE_LEGEND: EdgeLegendItem[] = [
  { types: ["cite"], label: "引用" },
  { types: ["tag"], label: "标签" },
  { types: ["similar"], label: "相似" },
  { types: ["link"], label: "双链" },
];

/** 图例里的节点样本：与画布同一套形态（实心 / 主题加环 / 虚拟节点虚线圈）。 */
function NodeSwatch({ kind, color }: { kind: GraphNode["kind"]; color: string }) {
  const virtual = isVirtualKind(kind);
  const ring = kind === "topic" && !virtual;
  return (
    <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" className="shrink-0">
      {ring ? (
        <circle cx="5" cy="5" r="4.3" fill="none" stroke={color} strokeWidth="1" />
      ) : null}
      <circle
        cx="5"
        cy="5"
        r={virtual ? 3.4 : 2.6}
        fill={virtual ? "none" : color}
        stroke={virtual ? color : "none"}
        strokeWidth={virtual ? 1.2 : 0}
        strokeDasharray={virtual ? "2 1.6" : undefined}
      />
    </svg>
  );
}

/**
 * 图例里的边样本：线宽与虚线集合和画布共用 `graph-constants`。
 * 星系模式（3D）画不了虚线（全实线），所以那里样本一律实线——如实反映。
 */
function LinkSwatch({ color, type, dashed }: { color: string; type: GraphLinkType; dashed: boolean }) {
  return (
    <span
      aria-hidden
      className="inline-block w-4 shrink-0 rounded-full"
      style={{
        height: Math.max(1.5, LINK_WIDTH[type]),
        backgroundColor: dashed ? undefined : color,
        backgroundImage: dashed
          ? `repeating-linear-gradient(to right, ${color} 0 2px, transparent 2px 4px)`
          : undefined,
      }}
    />
  );
}

type GraphColors = Record<string, string>;

/** 读当前主题下图谱要用的全部变量。 */
function readColors(): GraphColors {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => cssColor(style.getPropertyValue(name));
  return {
    ...Object.fromEntries(
      Object.entries(KIND_VAR).map(([kind, varName]) => [kind, read(varName)]),
    ),
    ...Object.fromEntries(
      Object.entries(LINK_VAR).map(([type, varName]) => [type, read(varName)]),
    ),
    /** 节点描边（小尺寸下的硬边）。 */
    outline: read("--graph-node-outline"),
    /** 标签文字与它的描边底（压在连线/节点上也读得清）。 */
    label: read("--graph-label"),
    canvas: read("--graph-canvas"),
  };
}

interface MutNode extends GraphNode {
  x?: number;
  y?: number;
  z?: number;
  fx?: number;
  fy?: number;
  fz?: number;
}

export function WikiGraph({
  fromHref = "/docs/wiki",
  focusDocId,
}: {
  fromHref?: string;
  /** 从阅读左栏进入时聚焦该文档的一跳/两跳邻域。 */
  focusDocId?: string;
}) {
  const [view, setView] = useState<ViewMode>("topics");
  const [includeDocLinks, setIncludeDocLinks] = useState(false);
  const [data, setData] = useState<GraphResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [mode, setMode] = useState<"2d" | "3d">("2d");
  const [colors, setColors] = useState<GraphColors | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [focusEnabled, setFocusEnabled] = useState(true);

  // 换文档 / 换视图时重新接受聚焦；用户点「查看全库」后不再强制拉回。
  useEffect(() => {
    setFocusEnabled(true);
  }, [focusDocId, view]);

  const wrapRef = useRef<HTMLDivElement>(null);
  const fgRef = useRef<{ zoomToFit: (ms?: number, px?: number) => void } | null>(null);

  // 取数：视图或「文档间关联」开关变化时重取（图谱无实时性要求）。
  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const query =
      view === "topics"
        ? `/api/wiki/graph?view=topics${includeDocLinks ? "&include=doc-links" : ""}`
        : "/api/wiki/graph?view=docs";
    setLoading(true);
    setError(null);
    setSelected(null);
    fetch(query, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(res.statusText))))
      .then((graph: GraphResponse) => {
        if (!alive) return;
        setData(graph);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!alive || (e instanceof DOMException && e.name === "AbortError")) return;
        setError(e instanceof Error ? e.message : "加载失败");
        setLoading(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [view, includeDocLinks]);

  // 颜色随主题翻转：监听 <html> class（next-themes 的 class 策略）。
  useEffect(() => {
    const update = () => setColors(readColors());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  // 画布尺寸跟随容器。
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

  // 数据就绪后收敛一帧视野。
  // 3D 必须用 0 时长：three-render-objects@1.46 的相机补间在 tween.js 23 下
  // 调用了已不存在的 `Tween.remove()`，一旦创建过相机补间，用户拖动旋转就会
  // 抛 `t.remove is not a function`。不创建补间即可绕开，视觉上也无需飞行动画。
  useEffect(() => {
    if (data && data.nodes.length > 0 && size.w > 0) {
      const t = setTimeout(() => fgRef.current?.zoomToFit(mode === "3d" ? 0 : 400, 40), 600);
      return () => clearTimeout(t);
    }
  }, [data, size, mode]);

  const reducedMotion = useMemo(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  /**
   * 阅读页进入时的局部图谱：当前文档 + 一跳邻居 + 邻居主题下的兄弟文档与
   * 相邻主题（两跳）。节点上限 80，避免「聚焦」反而画出全库。
   */
  const focusGraph = useMemo(() => {
    if (!focusEnabled || !focusDocId || !data) return null;
    const nodeById = new Map(data.nodes.map((node) => [node.id, node]));
    if (!nodeById.has(focusDocId)) return null;

    const keep = new Set<string>([focusDocId]);
    for (const link of data.links) {
      if (link.source === focusDocId) keep.add(link.target);
      if (link.target === focusDocId) keep.add(link.source);
    }
    for (const id of [...keep]) {
      if (keep.size > 80) break;
      const node = nodeById.get(id);
      if (!node || node.layer === "doc") continue;
      for (const link of data.links) {
        if (link.source === id) keep.add(link.target);
        if (link.target === id) keep.add(link.source);
      }
    }

    return {
      ...data,
      nodes: data.nodes.filter((node) => keep.has(node.id)),
      links: data.links.filter((link) => keep.has(link.source) && keep.has(link.target)),
    };
  }, [data, focusDocId, focusEnabled]);

  const shown = focusGraph ?? data;

  // 力导向要可变节点对象：深拷贝一份。
  // 主题视图把主题层钉在环（2D）或球壳（3D）上，文档自由受力聚在周围；
  // 只改位置与透明度、不改节点集合，避免力模拟反复重启。
  const graphData = useMemo(() => {
    if (!shown) return null;
    const clone = JSON.parse(JSON.stringify(shown)) as {
      nodes: MutNode[];
      links: Array<GraphLink & Record<string, unknown>>;
    };
    const topicLayer = clone.nodes.filter((node) => node.layer === "topic");
    const radius = Math.min(size.w, size.h) / 3 || 240;

    if (topicLayer.length > 0) {
      topicLayer.forEach((node, i) => {
        if (mode === "3d") {
          // Fibonacci 球面：主题数不同时也能均匀铺开。
          const n = Math.max(topicLayer.length, 1);
          const y = 1 - (i / Math.max(n - 1, 1)) * 2;
          const ring = Math.sqrt(Math.max(0, 1 - y * y));
          const phi = i * Math.PI * (3 - Math.sqrt(5));
          node.x = Math.cos(phi) * ring * radius;
          node.z = Math.sin(phi) * ring * radius;
          node.y = y * radius;
        } else {
          const angle = (i / Math.max(topicLayer.length, 1)) * Math.PI * 2;
          node.x = Math.cos(angle) * radius;
          node.y = Math.sin(angle) * radius;
          node.z = 0;
        }
        node.fx = node.x;
        node.fy = node.y;
        node.fz = node.z ?? 0;
      });
    }

    if (reducedMotion) {
      clone.nodes.forEach((node, i) => {
        if (node.fx !== undefined) return;
        // 主题视图的文档节点摆在内圈；文档层视图沿用原来的圆环。
        const base = topicLayer.length > 0 ? radius * 0.55 : Math.min(size.w, size.h) / 3 || 200;
        const angle = (i / Math.max(clone.nodes.length, 1)) * Math.PI * 2;
        node.x = Math.cos(angle) * base;
        node.y = Math.sin(angle) * base;
        node.z = 0;
      });
    }
    return clone;
  }, [shown, reducedMotion, size.w, size.h, mode]);

  // 点击主题进入聚焦：只点亮它的文档与相关主题（悬停优先）。
  const focused = view === "topics" && selected?.layer === "topic" ? selected.id : null;
  const focusId = hovered ?? focused;

  const neighbors = useMemo(() => {
    if (!focusId || !shown) return null;
    const set = new Set<string>([focusId]);
    for (const link of shown.links) {
      if (link.source === focusId) set.add(link.target);
      if (link.target === focusId) set.add(link.source);
    }
    return set;
  }, [focusId, shown]);

  const onSelect = useCallback(
    (node: { id?: string }) => {
      const next = shown?.nodes.find((n) => n.id === node.id) ?? null;
      // 再点一次同一个主题 = 退出聚焦。
      if (next && selected?.id === next.id && next.layer === "topic") {
        setSelected(null);
        return;
      }
      setSelected(next);
    },
    [shown, selected],
  );

  const empty = shown !== null && shown.nodes.length === 0;
  const canRender = shown !== null && !error && !empty && graphData && colors && size.w > 0;
  const topicTitles = useMemo(
    () => new Map((shown?.nodes ?? []).map((node) => [node.id, node.title])),
    [shown],
  );

  const legendKinds: GraphNode["kind"][] =
    view === "topics"
      ? ["topic", "index", "pending", "unfiled", "doc"]
      : ["synthesis", "index", "doc", "draft"];

  // 「文档间关联」打开后，文档层的四类边才真的画在主题图上，图例同步列出来。
  const edgeLegend = useMemo(
    () =>
      view === "topics" && includeDocLinks
        ? [...TOPIC_EDGE_LEGEND, ...DOC_EDGE_LEGEND]
        : view === "topics"
          ? TOPIC_EDGE_LEGEND
          : DOC_EDGE_LEGEND,
    [view, includeDocLinks],
  );

  return (
    <div
      className="relative h-full min-h-0 overflow-hidden rounded-2xl border border-foreground/10"
      // 画布底单独一档（--graph-canvas）：亮色下比页面布面深一档，
      // 浅色节点才衬得出来；暗色下比背景亮一档，与卡片同级。
      style={{ backgroundColor: "hsl(var(--graph-canvas))" }}
    >
      {/* 浮动工具条：图谱是沉浸式镜头，没有常驻左栏；操作全部收在这里。 */}
      <div className="pointer-events-none absolute inset-x-2 top-2 z-20 flex flex-wrap items-start justify-between gap-2">
        <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-foreground/10 bg-background/85 px-1.5 py-1.5 shadow-panel backdrop-blur">
          <Link
            href={fromHref}
            title="返回进入图谱前的页面"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-2xs font-medium text-muted-foreground transition hover:bg-foreground/[0.05] hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            返回
          </Link>
          <span className="h-3 w-px bg-foreground/10" aria-hidden />
          <p className="px-1 text-2xs text-muted-foreground">
            {shown
              ? focusGraph
                ? `${focusGraph.nodes.length} 个节点的邻域 · ${focusGraph.links.length} 条关联`
                : view === "topics" && shown.stats
                  ? `${shown.stats.topics} 个主题 · ${shown.stats.docs} 篇文档 · ${shown.links.length} 条关联`
                  : `${shown.nodes.length} 篇 · ${shown.links.length} 条关联`
              : "正在载入图谱…"}
          </p>
          {focusGraph ? (
            <button
              type="button"
              onClick={() => setFocusEnabled(false)}
              title="退出局部邻域，查看全库图谱"
              className="rounded-md border border-brand/40 bg-brand/10 px-2 py-0.5 text-2xs font-medium text-brand transition hover:bg-brand/15"
            >
              查看全库
            </button>
          ) : focusDocId && data && focusEnabled ? (
            <span
              title="当前文档还没有进入主题层（可能未被任何主题覆盖）"
              className="rounded-md border border-foreground/12 px-2 py-0.5 text-2xs text-muted-foreground"
            >
              文档不在图谱范围
            </span>
          ) : null}
        </div>
        <div className="pointer-events-auto flex max-w-full flex-wrap items-center justify-end gap-1.5 rounded-lg border border-foreground/10 bg-background/85 px-1.5 py-1.5 shadow-panel backdrop-blur">
          <div className="inline-flex rounded-md border border-foreground/12 bg-card p-0.5 text-2xs">
            <button
              type="button"
              onClick={() => setView("topics")}
              className={`rounded px-2 py-0.5 transition ${
                view === "topics"
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              主题
            </button>
            <button
              type="button"
              onClick={() => setView("docs")}
              className={`rounded px-2 py-0.5 transition ${
                view === "docs"
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              文档层
            </button>
          </div>
          {view === "topics" ? (
            <button
              type="button"
              onClick={() => setIncludeDocLinks((value) => !value)}
              aria-pressed={includeDocLinks}
              title="为聚焦主题补上文档之间的引用 / 标签 / 相似 / 双链边"
              className={`hidden rounded-md border px-2 py-1 text-2xs transition sm:inline-flex ${
                includeDocLinks
                  ? "border-brand/40 bg-brand/10 text-brand"
                  : "border-foreground/12 bg-card text-muted-foreground hover:text-foreground"
              }`}
            >
              文档间关联
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setMode(mode === "2d" ? "3d" : "2d")}
            disabled={!shown || shown.nodes.length === 0}
            title="切换星系模式（WebGL 3D，首次切换才加载分包）"
            className="inline-flex items-center gap-1.5 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Boxes className="size-3.5" />
            {mode === "2d" ? "星系模式" : "回到平面"}
          </button>
        </div>
      </div>

      <div ref={wrapRef} className="absolute inset-0">
        {error ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            图谱没能载入：{error}
          </div>
        ) : empty ? (
          <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center px-6 text-center">
            <Boxes className="size-6 text-muted-foreground" />
            <p className="mt-3 text-sm text-muted-foreground">
              库里还没有可展示的主题。整理几篇同主题文档，主题层就会长出来。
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
        ) : loading && !canRender ? (
          <div className="flex h-full items-center justify-center text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : mode === "3d" && canRender ? (
          <Graph3D
            width={size.w}
            height={size.h}
            graphData={graphData}
            colors={colors}
            weakDocs={view === "topics"}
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
            weakDocs={view === "topics"}
            showAllLabels={(shown?.nodes.length ?? 0) <= LABEL_ALL_MAX}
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

        {/* 零连线提示条：边是真实派生的，小库没有关联是常态。 */}
        {canRender && shown?.links.length === 0 ? (
          <div className="pointer-events-none absolute left-1/2 top-16 z-10 max-w-[calc(100%-1.5rem)] -translate-x-1/2 rounded-lg border border-foreground/10 bg-background/85 px-3 py-2 text-center text-2xs leading-relaxed text-muted-foreground backdrop-blur">
            {view === "topics" ? (
              <>
                主题之间还没有连线。图谱的边来自真实关联：主题的
                <b className="text-foreground">来源文档</b> · 主题页之间的
                <b className="text-foreground">双链</b> · 共享
                <b className="text-foreground">来源或标签</b>。
              </>
            ) : (
              <>
                这几篇之间还没有连线。图谱的边来自三种真实关联：
                <br />
                整理时<b className="text-foreground">引用</b>其它文档 · 给文档打
                <b className="text-foreground">共同标签</b> · 摘要
                <b className="text-foreground">语义相似</b>
              </>
            )}
          </div>
        ) : null}

        {/* 图例：左下角常驻（看懂颜色映射是理念①的底线） */}
        {colors && canRender ? (
          <div className="pointer-events-none absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-foreground/10 bg-background/80 px-3 py-1.5 text-3xs text-muted-foreground backdrop-blur">
            {legendKinds.map((kind) => (
              <span key={kind} className="inline-flex items-center gap-1">
                <NodeSwatch kind={kind} color={colors[kind] ?? "#94A3B8"} />
                {KIND_LABEL[kind]}
              </span>
            ))}
            {edgeLegend.map((item) => (
              <span key={item.label} className="inline-flex items-center gap-1">
                {item.types.map((type) => (
                  <LinkSwatch
                    key={type}
                    type={type}
                    color={colors[type] ?? "#94A3B8"}
                    dashed={mode === "2d" && DASHED_LINKS.has(type)}
                  />
                ))}
                {item.label}
              </span>
            ))}
          </div>
        ) : null}

        {/* 节点抽屉：点击滑出，不跳页（理念③） */}
        {selected ? (
          <aside className="absolute right-3 top-16 z-20 w-72 max-w-[calc(100%-1.5rem)] rounded-xl border border-foreground/10 bg-card p-4 shadow-panel-lg">
            <div className="flex items-center justify-between gap-2">
              <span className="rounded border border-foreground/15 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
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
            {typeof selected.docCount === "number" ? (
              <p className="mt-2 text-2xs text-muted-foreground">
                {selected.kind === "topic" ? "来源" : "文档"} {selected.docCount} 篇
              </p>
            ) : null}
            {selected.kind === "doc" && (selected.topicIds?.length ?? 0) > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1">
                {selected.topicIds?.map((id) => (
                  <Link
                    key={id}
                    href={`/docs/${id}`}
                    className="rounded border border-foreground/12 bg-secondary/40 px-1.5 py-0.5 text-3xs text-muted-foreground transition hover:text-foreground"
                  >
                    {topicTitles.get(id) ?? "主题"}
                  </Link>
                ))}
              </div>
            ) : null}

            <div className="mt-3 flex flex-wrap items-center gap-2">
              {selected.kind === "pending" && selected.tag ? (
                <CompileTopicButton tag={selected.tag} />
              ) : selected.kind === "topic" && selected.tag ? (
                <>
                  <Link
                    href={`/docs/${selected.id}`}
                    className="inline-flex items-center gap-1 rounded-md bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90"
                  >
                    打开主题页
                  </Link>
                  <CompileTopicButton tag={selected.tag} />
                </>
              ) : selected.kind === "unfiled" ? (
                <Link
                  href="/docs/all"
                  className="inline-flex items-center gap-1 rounded-md bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90"
                >
                  去文档列表
                </Link>
              ) : selected.kind === "index" || selected.kind === "synthesis" || selected.kind === "doc" || selected.kind === "draft" ? (
                <Link
                  href={`/docs/${selected.id}`}
                  className="inline-flex items-center gap-1 rounded-md bg-foreground px-2.5 py-1 text-2xs font-medium text-background transition hover:opacity-90"
                >
                  打开文档
                </Link>
              ) : null}
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
