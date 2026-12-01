// @vitest-environment jsdom
/**
 * 图谱点选的组件级回归（2026-12-01「平面模式点不中、星系模式能点」排障）。
 *
 * 纯函数测不到这件事：force-graph 的点击/悬停不看可见圆，而是在影子 canvas
 * 上按唯一拾取色画命中区再读像素。默认命中半径依赖 nodeRelSize，而自绘节点
 * 时它被设成 0 → 命中区约 1px → 平面模式点不中；3D 走 raycaster 不受影响。
 * 这里 mock 掉两个渲染内核，直接检查交给它们的 props：
 *   1. 2D 必须传 nodePointerAreaPaint，且命中圆与可见圆同心、半径更大；
 *   2. 缩放变小命中区按屏幕像素补偿（缩得再小也好点）；
 *   3. 两种模式的 onNodeClick 都把 id 归一化为字符串（同一份 onSelect）；
 *   4. 两种模式都有"点背景关抽屉"，交互口径统一。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const captured = vi.hoisted(() => ({
  props2d: null as Record<string, unknown> | null,
  props3d: null as Record<string, unknown> | null,
}));

vi.mock("react-force-graph-2d", async () => {
  const React = await import("react");
  return {
    default: React.forwardRef(function MockFG2D(
      props: Record<string, unknown>,
      _ref: unknown,
    ) {
      captured.props2d = props;
      return React.createElement("div", { "data-testid": "fg2d" });
    }),
  };
});

vi.mock("react-force-graph-3d", async () => {
  const React = await import("react");
  return {
    default: React.forwardRef(function MockFG3D(
      props: Record<string, unknown>,
      _ref: unknown,
    ) {
      captured.props3d = props;
      return React.createElement("div", { "data-testid": "fg3d" });
    }),
  };
});

// 3D 组件会 new 出球体；jsdom 没有 WebGL，占位即可（这里只查 props 接线）。
vi.mock("three", () => ({
  Color: class {
    constructor(_color: string) {}
  },
  Group: class {
    add(_obj: unknown) {}
  },
  Mesh: class {
    constructor(_geometry: unknown, _material: unknown) {}
  },
  SphereGeometry: class {
    constructor(_radius: number, _w: number, _h: number) {}
  },
  MeshBasicMaterial: class {
    constructor(_opts: unknown) {}
  },
}));

import WikiGraph2D from "../src/components/wiki/WikiGraph2D";
import WikiGraph3D from "../src/components/wiki/WikiGraph3D";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  captured.props2d = null;
  captured.props3d = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

const node = {
  id: "a",
  title: "会议纪要",
  kind: "doc",
  summary: "",
  x: 10,
  y: 20,
} as const;

async function render2d(
  onSelect: (n: { id?: string }) => void,
  onHover: (n: { id?: string } | null) => void = () => {},
) {
  await act(async () => {
    root!.render(
      <WikiGraph2D
        width={800}
        height={600}
        graphData={{ nodes: [{ ...node }], links: [] }}
        colors={{ doc: "#888", text: "#333" }}
        neighbors={null}
        showAllLabels
        hovered={null}
        reducedMotion={false}
        onNodeClick={onSelect}
        onBackgroundClick={() => {}}
        onNodeHover={onHover}
      />,
    );
  });
  return captured.props2d!;
}

test("2D 有独立的命中区绘制，且与可见圆同心、半径更大", async () => {
  const props = await render2d(() => {});
  const paint = props.nodePointerAreaPaint as (
    n: unknown,
    color: string,
    ctx: CanvasRenderingContext2D,
    scale: number,
  ) => void;
  expect(typeof paint).toBe("function");

  let fillStyle = "";
  let arcArgs: number[] | null = null;
  const ctx = {
    set fillStyle(v: string) {
      fillStyle = v;
    },
    beginPath() {},
    arc(...args: number[]) {
      arcArgs = args;
    },
    fill() {},
  } as unknown as CanvasRenderingContext2D;

  paint(node, "#123456", ctx, 1);
  expect(fillStyle).toBe("#123456"); // 必须用库的拾取色，否则读像素找不到节点
  expect(arcArgs).not.toBeNull();
  const [x, y, radius] = arcArgs!;
  expect([x, y]).toEqual([10, 20]);
  // doc 可见半径 4；命中区至少比它大（nodeRelSize=0 时默认只有 1px）。
  expect(radius).toBeGreaterThan(4);
});

test("缩放变小时命中区按屏幕像素补偿", async () => {
  const props = await render2d(() => {});
  const paint = props.nodePointerAreaPaint as (
    n: unknown,
    color: string,
    ctx: CanvasRenderingContext2D,
    scale: number,
  ) => void;
  const radiusAt = (scale: number) => {
    let r = 0;
    const ctx = {
      set fillStyle(_v: string) {},
      beginPath() {},
      arc(...args: number[]) {
        r = args[2];
      },
      fill() {},
    } as unknown as CanvasRenderingContext2D;
    paint(node, "#000000", ctx, scale);
    return r * scale; // 换算回屏幕像素
  };
  // 屏幕命中半径始终 = 可见圆屏幕半径 + 固定 6px 余量：
  // scale=1 → 4+6=10；scale=0.25 → 1+6=7。缩得小也留得住手指/鼠标。
  expect(radiusAt(1)).toBeCloseTo(10, 5);
  expect(radiusAt(0.25)).toBeCloseTo(7, 5);
});

test("两种模式点击节点都把 id 归一化为字符串，交给同一份 onSelect", async () => {
  const onSelect2d = vi.fn();
  const onHover2d = vi.fn();
  const props2d = await render2d(onSelect2d, onHover2d);
  (props2d.onNodeClick as (n: { id?: string | number }) => void)({ id: 123 });
  expect(onSelect2d).toHaveBeenCalledWith({ id: "123" });
  (props2d.onNodeHover as (n: { id?: string | number } | null) => void)({ id: 7 });
  expect(onHover2d).toHaveBeenCalledWith({ id: "7" });
  (props2d.onNodeHover as (n: { id?: string | number } | null) => void)(null);
  expect(onHover2d).toHaveBeenLastCalledWith(null);

  const onSelect3d = vi.fn();
  const onBackground3d = vi.fn();
  await act(async () => {
    root!.render(
      <WikiGraph3D
        width={800}
        height={600}
        graphData={{ nodes: [{ ...node }], links: [] }}
        colors={{ doc: "#888" }}
        onNodeClick={onSelect3d}
        onBackgroundClick={onBackground3d}
        bindRef={() => {}}
      />,
    );
  });
  const props3d = captured.props3d!;
  (props3d.onNodeClick as (n: { id?: string | number }) => void)({ id: 456 });
  expect(onSelect3d).toHaveBeenCalledWith({ id: "456" });
  expect(typeof props3d.onBackgroundClick).toBe("function");
  (props3d.onBackgroundClick as () => void)();
  expect(onBackground3d).toHaveBeenCalledOnce();

  // 2D 也有同一个"点背景关抽屉"入口
  expect(typeof props2d.onBackgroundClick).toBe("function");
});
