"use client";

import type { ChartBlockT } from "@/lib/chat/blocks-schema";
import { NEUTRAL_HEX } from "@/lib/theme/tokens";

/**
 * 图表块渲染器：自写 SVG（折 / 柱 / 饼 / 雷达）。
 *
 *   - 不依赖任何运行时包：体积零成本，主题色克制（只用中性灰阶）。
 *   - viewBox 用 640×280 / 320×280 等固定值，css width:100% 自适应放大。
 *   - 坐标变换集中在每个子组件的 pad / x / y 闭包内，便于复用。
 *
 * 颜色策略：所有图表使用中性灰阶（slate-300 ~ slate-900），与品牌色**解耦**——
 * 数据多系列时不同 yKey 用不同灰度区分，而不是上主题色；
 * 这样一来图表既不会跟界面的主 CTA 抢注意力，也不会因为换品牌色而需要重新调色。
 * 灰阶本身仍然只有一处定义：`lib/theme/tokens.ts` 的 `NEUTRAL_HEX`。
 */
const SLATE = [
  NEUTRAL_HEX[900],
  NEUTRAL_HEX[700],
  NEUTRAL_HEX[500],
  NEUTRAL_HEX[400],
  NEUTRAL_HEX[300],
];
const GRID = NEUTRAL_HEX[200];
const AXIS_LABEL = NEUTRAL_HEX[400];

export function ChartBlock({ block }: { block: ChartBlockT }) {
  const { chartType, title, data } = block;
  if (!Array.isArray(data) || data.length === 0) {
    return <Empty title={title} reason="没有数据" />;
  }

  return (
    <div className="my-3 rounded-xl border border-foreground/10 bg-card p-4 shadow-panel">
      {title && (
        <div className="mb-2 text-sm font-medium text-foreground">{title}</div>
      )}
      <div className="overflow-x-auto">
        {chartType === "line" && <LineChart block={block} />}
        {chartType === "bar" && <BarChart block={block} />}
        {chartType === "pie" && <PieChart block={block} />}
        {chartType === "radar" && <RadarChart block={block} />}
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
          stroke={GRID}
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
          fill={AXIS_LABEL}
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
          fill={AXIS_LABEL}
        >
          {t.label}
        </text>
      ))}
      {/* 数据线 + 圆点 */}
      {yKeys.map((k, ki) => {
        const color = SLATE[ki % SLATE.length];
        const path = data
          .map((d, i) => `${i === 0 ? "M" : "L"}${xAt(i)},${yAt(Number(d[k]))}`)
          .join(" ");
        return (
          <g key={k}>
            <path d={path} stroke={color} strokeWidth="1.5" fill="none" />
            {data.map((d, i) => (
              <circle
                key={`p${k}${i}`}
                cx={xAt(i)}
                cy={yAt(Number(d[k]))}
                r={2.5}
                fill={color}
              />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

/* ---------- 柱状图 ---------- */
function BarChart({ block }: { block: ChartBlockT }) {
  const { data, xKey, yKeys = [] } = block;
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
              const color = SLATE[ki % SLATE.length];
              const x = groupX + ki * barW;
              const top = yAt(v);
              return (
                <rect
                  key={k}
                  x={x}
                  y={top}
                  width={Math.max(1, barW * 0.9)}
                  height={pad.t + innerH - top}
                  fill={color}
                  rx={1}
                />
              );
            })}
            <text
              x={pad.l + i * groupW + groupW / 2}
              y={H - 8}
              textAnchor="middle"
              fontSize="10"
              fill={AXIS_LABEL}
            >
              {String(d[xKey] ?? "")}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/* ---------- 饼图 ---------- */
function PieChart({ block }: { block: ChartBlockT }) {
  const { data, nameKey, valueKey } = block;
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
      color: SLATE[i % SLATE.length],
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
            fill={a.color}
            stroke={NEUTRAL_HEX[0]}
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
            stroke={GRID}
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
              stroke={GRID}
            />
          );
        })}
        {yKeys.map((k, ki) => {
          const color = SLATE[ki % SLATE.length];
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
                fill={color}
                fillOpacity={0.18}
                stroke={color}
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