"use client";

import { useState } from "react";

import type { ChartBlockT } from "@/lib/chat/blocks-schema";
import {
  applyBlockDefaults,
  parseBlockKindPref,
  userPaletteHex,
} from "@/lib/preferences/block-defaults";
import { blockPrefScope, usePref } from "@/lib/preferences/store";
import { useBlockContext } from "./block-context";

/**
 * 图表块渲染器：自写 SVG（折 / 柱 / 饼 / 雷达）。
 *
 *   - 不依赖任何运行时包：体积零成本，主题色克制（只用中性灰阶）。
 *   - viewBox 用 640×280 / 320×280 等固定值，css width:100% 自适应放大。
 *   - 坐标变换集中在每个子组件的 pad / x / y 闭包内，便于复用。
 *
 * 交互（折线 / 柱状）：
 *   - 悬浮某一列：整列浅色高亮 + 气泡显示该行的各项数值（纯本地 state）
 *   - 点击某一列：以用户身份发起追问（useBlockContext().ask）
 *     于是"这个数为什么是这样"从"用户自己组织语言重问"变成一次点击。
 *     工作台预览 / 分享页拿不到对话上下文，.ctx.canAsk 为 false，
 *     只有悬浮、没有点击——块自动退化成纯展示。
 *
 * 颜色策略：所有图表使用中性灰阶，与品牌色**解耦**——
 * 数据多系列时不同 yKey 用不同灰度区分，而不是上主题色；
 * 这样一来图表既不会跟界面的主 CTA 抢注意力，也不会因为换品牌色而需要重新调色。
 *
 * 但"哪个灰"必须**跟着明暗模式翻转**（见 `lib/theme/tokens.ts` 的 `--chart-*`）：
 * 浅色底上柱子是深灰，深色底上柱子要是浅灰。以前这里引用的是写死的灰阶常量，
 * 于是深色模式下柱子是接近黑的深灰、压在近黑的卡片上基本看不见。
 * 现在一律走 CSS 变量（用 style 而不是 SVG 属性——presentation attribute 对
 * var() 的支持并不可靠，内联 style 才是稳的），回退值写成 HSL 分量。
 */
const SERIES = [
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
] as const;

/** 第 i 个数据系列的颜色。回退值必须是 HSL 分量，写成 hex 会让 hsl() 解析失败。 */
function seriesColor(i: number, palette: string[] | null): string {
  // 用户色板（块偏好）优先，按序循环；没设偏好回落中性灰阶 CSS 变量。
  if (palette && palette.length > 0) return palette[i % palette.length];
  return `hsl(var(${SERIES[i % SERIES.length]}, 222 47% 11%))`;
}

/**
 * 本组件树共用的一块用户偏好快照。
 * selector 订阅（zustand）：只有 chart 偏好变化时这些组件重渲染——
 * 其它块/外观偏好变了与图表无关，不该惊动这里。
 */
function useChartPref() {
  const raw = usePref(blockPrefScope("chart"));
  return parseBlockKindPref(raw);
}
const GRID = "hsl(var(--chart-grid, 214 32% 91%))";
const AXIS_LABEL = "hsl(var(--chart-axis, 215 20% 65%))";
/** 悬浮高亮：以前写死 4% 黑，深色模式下等于没有，现在跟着前景色走。 */
const HOVER_BAND = "hsl(var(--foreground, 222 47% 11%) / 0.06)";

export function ChartBlock({ block }: { block: ChartBlockT }) {
  // 渲染合并（§4.1）：用户偏好 fill-missing 补缺（chartType/xKey/yKeys…），
  // 块 props 已有的值（含就地编辑过的）不动。老内容立即换装。
  const pref = useChartPref();
  const merged = applyBlockDefaults("chart", block, pref) as ChartBlockT;
  const { chartType, title, data } = merged;
  if (!Array.isArray(data) || data.length === 0) {
    return <Empty title={title} reason="没有数据" />;
  }

  return (
    <div className="my-3 rounded-xl border border-foreground/10 bg-card p-4 shadow-panel">
      {title && (
        <div className="mb-2 text-sm font-medium text-foreground">{title}</div>
      )}
      <div className="overflow-x-auto">
        {chartType === "line" && <LineChart block={merged} />}
        {chartType === "bar" && <BarChart block={merged} />}
        {chartType === "pie" && <PieChart block={merged} />}
        {chartType === "radar" && <RadarChart block={merged} />}
      </div>
    </div>
  );
}

function Empty({ title, reason }: { title?: string; reason: string }) {
  return (
    <div className="my-3 rounded-xl border border-dashed border-foreground/15 bg-card p-6 text-sm text-muted-foreground">
      {title && <div className="mb-1 font-medium text-foreground">{title}</div>}
      {reason}
    </div>
  );
}

/* ---------- 折线图 ---------- */
function LineChart({ block }: { block: ChartBlockT }) {
  const { data, xKey, yKeys = [] } = block;
  const palette = userPaletteHex(useChartPref());
  // hook 必须早于下面的 early return，否则条件返回会打乱 hook 顺序。
  const ctx = useBlockContext();
  const [hover, setHover] = useState<number | null>(null);
  if (!xKey || yKeys.length === 0) {
    return <Empty title={block.title} reason="折线图需要 xKey 与 yKeys" />;
  }
  const W = 640;
  const H = 280;
  const pad = { l: 40, r: 16, t: 16, b: 28 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;

  // 计算 y 范围
  let yMin = Infinity;
  let yMax = -Infinity;
  data.forEach((d) => {
    yKeys.forEach((k) => {
      const v = Number(d[k]);
      if (Number.isFinite(v)) {
        yMin = Math.min(yMin, v);
        yMax = Math.max(yMax, v);
      }
    });
  });
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
    return <Empty title={block.title} reason="数据不是数字" />;
  }
  if (yMin === yMax) {
    yMin -= 1;
    yMax += 1;
  }

  const xAt = (i: number) =>
    pad.l +
    (data.length === 1 ? innerW / 2 : (i / (data.length - 1)) * innerW);
  const yAt = (v: number) =>
    pad.t + innerH - ((v - yMin) / (yMax - yMin)) * innerH;

  // 悬浮热区：以每个数据点为中心切一条竖带（折线的点是"铺开"的，
  // 不像柱状那样均分，所以要按点半宽算，否则高亮会和数据点错开半格）。
  const bandW = innerW / Math.max(1, data.length - 1);
  const hitX = (i: number) =>
    Math.min(Math.max(xAt(i) - bandW / 2, pad.l), pad.l + innerW - bandW);

  const xTicks = data.map((d, i) => ({
    px: xAt(i),
    label: String(d[xKey] ?? ""),
  }));
  const yTicks = [yMin, (yMin + yMax) / 2, yMax].map((v) => ({
    py: yAt(v),
    label: Number.isInteger(v) ? String(v) : v.toFixed(1),
  }));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-2xl">
      {/* 水平网格 */}
      {yTicks.map((t, i) => (
        <line
          key={`g${i}`}
          x1={pad.l}
          x2={W - pad.r}
          y1={t.py}
          y2={t.py}
          style={{ stroke: GRID }}
          strokeDasharray="2 3"
        />
      ))}
      {/* y 轴标签 */}
      {yTicks.map((t, i) => (
        <text
          key={`yl${i}`}
          x={pad.l - 6}
          y={t.py}
          textAnchor="end"
          alignmentBaseline="middle"
          fontSize="10"
          style={{ fill: AXIS_LABEL }}
        >
          {t.label}
        </text>
      ))}
      {/* x 轴标签 */}
      {xTicks.map((t, i) => (
        <text
          key={`xl${i}`}
          x={t.px}
          y={H - 8}
          textAnchor="middle"
          fontSize="10"
          style={{ fill: AXIS_LABEL }}
        >
          {t.label}
        </text>
      ))}
      {/* 数据线 + 圆点 */}
      {yKeys.map((k, ki) => {
        const color = seriesColor(ki, palette);
        const path = data
          .map((d, i) => `${i === 0 ? "M" : "L"}${xAt(i)},${yAt(Number(d[k]))}`)
          .join(" ");
        return (
          <g key={k}>
            <path
              d={path}
              style={{ stroke: color }}
              strokeWidth="1.5"
              fill="none"
            />
            {data.map((d, i) => (
              <circle
                key={`p${k}${i}`}
                cx={xAt(i)}
                cy={yAt(Number(d[k]))}
                r={hover === i ? 4 : 2.5}
                style={{ fill: color }}
              />
            ))}
          </g>
        );
      })}

      {/* 交互层：每列一块透明热区，负责悬浮高亮 / 气泡 / 点击追问。
          画在数据之后，才能盖在数据上面接收事件；高亮只用 4% 黑，不遮数据。 */}
      {data.map((d, i) => (
        <rect
          key={`hit${i}`}
          x={hitX(i)}
          y={pad.t}
          width={bandW}
          height={innerH}
          style={{ fill: hover === i ? HOVER_BAND : "transparent" }}
          className={ctx.canAsk ? "cursor-pointer" : undefined}
          onMouseEnter={() => setHover(i)}
          onMouseLeave={() => setHover(null)}
          onClick={() => {
            if (ctx.canAsk && xKey) ctx.ask(askAboutRow(block, d, xKey));
          }}
        />
      ))}

      {hover !== null && xKey ? (
        <ChartTooltip
          W={W}
          x={xAt(hover)}
          title={String(data[hover][xKey] ?? "")}
          rows={yKeys.map((k, ki) => ({
            key: k,
            value: formatNum(Number(data[hover][k])),
            color: seriesColor(ki, palette),
          }))}
        />
      ) : null}
    </svg>
  );
}

/* ---------- 柱状图 ---------- */
function BarChart({ block }: { block: ChartBlockT }) {
  const { data, xKey, yKeys = [] } = block;
  const palette = userPaletteHex(useChartPref());
  const ctx = useBlockContext();
  const [hover, setHover] = useState<number | null>(null);
  if (!xKey || yKeys.length === 0) {
    return <Empty title={block.title} reason="柱状图需要 xKey 与 yKeys" />;
  }
  const W = 640;
  const H = 280;
  const pad = { l: 40, r: 16, t: 16, b: 28 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;

  let yMin = 0;
  let yMax = -Infinity;
  data.forEach((d) =>
    yKeys.forEach((k) => {
      const v = Number(d[k]);
      if (Number.isFinite(v)) yMax = Math.max(yMax, v);
    }),
  );
  if (!Number.isFinite(yMax)) {
    return <Empty title={block.title} reason="数据不是数字" />;
  }
  if (yMax === 0) yMax = 1;

  const groupW = innerW / Math.max(1, data.length);
  const barW = (groupW * 0.7) / Math.max(1, yKeys.length);
  const yAt = (v: number) =>
    pad.t + innerH - ((v - yMin) / (yMax - yMin)) * innerH;
  const yTicks = [yMin, (yMin + yMax) / 2, yMax].map((v) => ({
    py: yAt(v),
    label: Number.isInteger(v) ? String(v) : v.toFixed(1),
  }));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-2xl">
      {yTicks.map((t, i) => (
        <line
          key={`g${i}`}
          x1={pad.l}
          x2={W - pad.r}
          y1={t.py}
          y2={t.py}
          stroke={GRID}
          strokeDasharray="2 3"
        />
      ))}
      {yTicks.map((t, i) => (
        <text
          key={`yl${i}`}
          x={pad.l - 6}
          y={t.py}
          textAnchor="end"
          alignmentBaseline="middle"
          fontSize="10"
          fill={AXIS_LABEL}
        >
          {t.label}
        </text>
      ))}
      {data.map((d, i) => {
        const groupX = pad.l + i * groupW + (groupW * 0.15);
        return (
          <g key={`grp${i}`}>
            {yKeys.map((k, ki) => {
              const v = Number(d[k]);
              if (!Number.isFinite(v)) return null;
              const color = seriesColor(ki, palette);
              const x = groupX + ki * barW;
              const top = yAt(v);
              return (
                <rect
                  key={k}
                  x={x}
                  y={top}
                  width={Math.max(1, barW * 0.9)}
                  height={pad.t + innerH - top}
                  style={{ fill: color }}
                  rx={1}
                />
              );
            })}
            <text
              x={pad.l + i * groupW + groupW / 2}
              y={H - 8}
              textAnchor="middle"
              fontSize="10"
              style={{ fill: AXIS_LABEL }}
            >
              {String(d[xKey] ?? "")}
            </text>
          </g>
        );
      })}

      {/* 交互层：整组一块热区（柱图按组均分，直接用 groupW） */}
      {data.map((d, i) => (
        <rect
          key={`hit${i}`}
          x={pad.l + i * groupW}
          y={pad.t}
          width={groupW}
          height={innerH}
          style={{ fill: hover === i ? HOVER_BAND : "transparent" }}
          className={ctx.canAsk ? "cursor-pointer" : undefined}
          onMouseEnter={() => setHover(i)}
          onMouseLeave={() => setHover(null)}
          onClick={() => {
            if (ctx.canAsk) ctx.ask(askAboutRow(block, d, xKey));
          }}
        />
      ))}

      {hover !== null ? (
        <ChartTooltip
          W={W}
          x={pad.l + hover * groupW + groupW / 2}
          title={String(data[hover][xKey] ?? "")}
          rows={yKeys.map((k, ki) => ({
            key: k,
            value: formatNum(Number(data[hover][k])),
            color: seriesColor(ki, palette),
          }))}
        />
      ) : null}
    </svg>
  );
}

/* ---------- 交互辅助 ---------- */

function formatNum(v: number): string {
  if (!Number.isFinite(v)) return "-";
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/**
 * 点某一列时要问的那句话。
 *
 * 刻意把"这一项的值"也写进去：否则只说"讲讲 Q2"，模型并不知道用户指的是
 * 哪张图、哪个数，回答会泛泛而论。带上数据与来源，追问才有落点。
 */
function askAboutRow(
  block: ChartBlockT,
  row: Record<string, unknown>,
  xKey: string,
): string {
  const x = String(row[xKey] ?? "这一项");
  const head = block.title ? `图表「${block.title}」` : "这张图表";
  const values = (block.yKeys ?? [])
    .filter((k) => Number.isFinite(Number(row[k])))
    .map((k) => `${k} ${formatNum(Number(row[k]))}`)
    .join("、");
  return `${head}中 ${xKey} 为「${x}」${values ? `（${values}）` : ""} 的这一项展开讲讲：它为什么是这个值，有哪些影响因素？`;
}

/**
 * 悬浮气泡。
 *
 * 用 SVG 原语画而不是 HTML 浮层：图表会被塞进各种容器（对话气泡、工件预览、
 * 分享页），HTML 浮层要处理定位与溢出，SVG 内部画则永远跟着 viewBox 缩放。
 * 代价是宽度只能按字数估——对"季度 / 营收 120"这种短标签够用了。
 */
function ChartTooltip({
  W,
  x,
  title,
  rows,
}: {
  W: number;
  x: number;
  title: string;
  rows: Array<{ key: string; value: string; color: string }>;
}) {
  const lines = [title, ...rows.map((r) => `${r.key} ${r.value}`)];
  const maxChars = Math.max(...lines.map((l) => l.length));
  const w = Math.min(W - 8, 14 + maxChars * 6.6);
  const h = 10 + lines.length * 14;
  // 贴着列画，超出 viewBox 就夹回来，避免气泡被裁掉半截。
  const tx = Math.max(2, Math.min(x - w / 2, W - w - 2));

  return (
    // pointerEvents: none —— 气泡必须"透明"，否则鼠标移到它上面会触发
    // 热区的 mouseleave，气泡自己又消失，出现闪烁。
    <g pointerEvents="none">
      <rect
        x={tx}
        y={4}
        width={w}
        height={h}
        rx="4"
        style={{
          // 以前用 --loom-surface（工件变量，深色模式下不翻转，气泡会是一块白），
          // 改用应用自己的 popover / border —— 它们在两套模式下都跟着走。
          fill: "hsl(var(--popover, 0 0% 100%))",
          stroke: "hsl(var(--border, 220 14% 86%))",
        }}
      />
      {lines.map((line, i) => (
        <text
          key={`tl${i}`}
          x={tx + 7}
          y={18 + i * 14}
          fontSize="10"
          fontWeight={i === 0 ? 600 : 400}
          style={{
            fill: i === 0
              ? "hsl(var(--foreground, 222 47% 11%))"
              : "hsl(var(--muted-foreground, 220 9% 42%))",
          }}
        >
          {line}
        </text>
      ))}
    </g>
  );
}

/* ---------- 饼图 ---------- */
function PieChart({ block }: { block: ChartBlockT }) {
  const { data, nameKey, valueKey } = block;
  const palette = userPaletteHex(useChartPref());
  if (!nameKey || !valueKey) {
    return <Empty title={block.title} reason="饼图需要 nameKey 与 valueKey" />;
  }
  const W = 320;
  const H = 280;
  const cx = W / 2;
  const cy = H / 2;
  const r = 100;

  const total = data.reduce(
    (s, d) => s + Number(d[valueKey] || 0),
    0,
  );
  if (total <= 0) {
    return <Empty title={block.title} reason="饼图总和为 0" />;
  }
  let acc = 0;
  const arcs = data.map((d, i) => {
    const v = Number(d[valueKey]);
    const start = (acc / total) * Math.PI * 2 - Math.PI / 2;
    acc += v;
    const end = (acc / total) * Math.PI * 2 - Math.PI / 2;
    return {
      label: String(d[nameKey] ?? ""),
      value: v,
      color: seriesColor(i, palette),
      path: arcPath(cx, cy, r, start, end),
    };
  });

  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-72 shrink-0">
        {arcs.map((a, i) => (
          <path
            key={`arc${i}`}
            d={a.path}
            style={{
              fill: a.color,
              // 扇区之间的分隔线取卡片底色：以前写死白色，深色下会变成一圈亮边。
              stroke: "hsl(var(--card, 222 40% 97.5%))",
            }}
            strokeWidth="1"
          />
        ))}
      </svg>
      <div className="flex flex-col gap-1 text-xs">
        {arcs.map((a, i) => (
          <div key={`leg${i}`} className="flex items-center gap-2">
            <span
              className="inline-block size-2 rounded-sm"
              style={{ background: a.color }}
            />
            <span className="text-foreground">{a.label}</span>
            <span className="text-muted-foreground">{a.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function arcPath(
  cx: number,
  cy: number,
  r: number,
  start: number,
  end: number,
) {
  const x1 = cx + r * Math.cos(start);
  const y1 = cy + r * Math.sin(start);
  const x2 = cx + r * Math.cos(end);
  const y2 = cy + r * Math.sin(end);
  const large = end - start > Math.PI ? 1 : 0;
  return `M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} Z`;
}

/* ---------- 雷达图 ---------- */
function RadarChart({ block }: { block: ChartBlockT }) {
  const { data, yKeys = [] } = block;
  const palette = userPaletteHex(useChartPref());
  if (yKeys.length === 0 || data.length === 0) {
    return (
      <Empty title={block.title} reason="雷达图需要 yKeys 和至少 1 行数据" />
    );
  }
  const W = 320;
  const H = 280;
  const cx = W / 2;
  const cy = H / 2;
  const r = 100;
  const N = data.length;
  const angle = (i: number) =>
    -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, N);

  let yMax = -Infinity;
  data.forEach((d) =>
    yKeys.forEach((k) => {
      const v = Number(d[k]);
      if (Number.isFinite(v)) yMax = Math.max(yMax, v);
    }),
  );
  if (!Number.isFinite(yMax) || yMax <= 0) yMax = 1;

  const rings = [0.33, 0.66, 1].map((t) =>
    Array.from({ length: N }, (_, i) => {
      const a = angle(i);
      return [cx + r * t * Math.cos(a), cy + r * t * Math.sin(a)];
    }),
  );

  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-72 shrink-0">
        {rings.map((ring, i) => (
          <polygon
            key={`ring${i}`}
            points={ring.map((p) => p.join(",")).join(" ")}
            fill="none"
            style={{ stroke: GRID }}
          />
        ))}
        {Array.from({ length: N }, (_, i) => {
          const a = angle(i);
          return (
            <line
              key={`axis${i}`}
              x1={cx}
              y1={cy}
              x2={cx + r * Math.cos(a)}
              y2={cy + r * Math.sin(a)}
              style={{ stroke: GRID }}
            />
          );
        })}
        {yKeys.map((k, ki) => {
          const color = seriesColor(ki, palette);
          const points = data
            .map((d, i) => {
              const v = Number(d[k]);
              const t = Math.max(0, Math.min(1, v / yMax));
              const a = angle(i);
              return [cx + r * t * Math.cos(a), cy + r * t * Math.sin(a)];
            })
            .map((p) => p.join(","))
            .join(" ");
          return (
            <g key={k}>
              <polygon
                points={points}
                style={{ fill: color, stroke: color }}
                fillOpacity={0.18}
              />
            </g>
          );
        })}
      </svg>
      <div className="flex flex-col gap-1 text-xs">
        {data.map((d, i) => (
          <div key={`row${i}`} className="text-foreground">
            {Object.entries(d)
              .slice(0, 2)
              .map(([k, v]) => `${k}: ${v}`)
              .join(" · ")}
          </div>
        ))}
      </div>
    </div>
  );
}