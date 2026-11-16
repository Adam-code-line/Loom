// @vitest-environment jsdom
/**
 * LiveRoom 的**组件级**回归（世界块方案 §13.10 / §13.11 的收尾）。
 *
 * 为什么要这一层：本节前 7 轮线上故障里，有 4 轮是纯函数测试照不到的地方——
 * 注册与卸载的时序、useSyncExternalStore 的快照引用、同名块接管、卸载后门
 * 退回虚掩。这些只在"真的把组件挂进 DOM"时才成立，纯函数怎么测都不会红。
 *
 * 依赖只多一个 `jsdom`（不引 testing-library）：渲染用 react-dom/client，
 * 交互用原生 dispatchEvent，断言用 querySelector / textContent。够用，也
 * 少一层抽象——这层测试的目的是**看真实 DOM 里发生了什么**。
 *
 * R3F 相关的部分全部 mock 掉：jsdom 没有 WebGL，而本文件要验证的是
 * "谁是视口 / 谁是卡片 / 门连不连得上"，与画布怎么画无关。
 */
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("@react-three/fiber", () => ({
  // 视口占位：断言"这一块正在 3D 里"就数它的数量
  Canvas: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="viewport">{children}</div>
  ),
  useFrame: () => {},
}));

vi.mock("@react-three/drei", () => ({ OrbitControls: () => null }));

import SceneCanvas from "../src/components/render/scene3d/SceneCanvas";
import {
  BlockContextProvider,
  type BlockContextValue,
} from "../src/components/render/block-context";
import {
  _resetForTests,
  getWorld,
  hasRoom,
  travel,
} from "../src/lib/game/world-session";
import type { Scene3dBlockT } from "../src/lib/chat/blocks-schema";

// jsdom 没实现的两个浏览器 API：滚动与视口观察（GameScene 用它判"离屏就暂停"）
Element.prototype.scrollIntoView = () => {};
class FakeIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.IntersectionObserver = FakeIntersectionObserver as never;

/** 一个最小可玩房间：一面墙 + 一扇指向 other 的门。 */
function roomBlock(
  roomId: string,
  other: string,
  opts: { id?: string; world?: string } = {},
): Scene3dBlockT {
  return {
    kind: "scene3d",
    id: opts.id ?? `blk_${roomId}`,
    caption: `${roomId} 房间`,
    controls: { move: "wasd", camera: "follow", speed: 4 },
    player: { geometry: "sphere", position: [0, 0, 0] },
    objects: [
      {
        geometry: "box",
        position: [0, 0.5, -4],
        params: { width: 8, height: 2, depth: 0.3 },
        solid: true,
      },
    ],
    world: { id: opts.world ?? "house", title: "我的家" },
    room: { id: roomId, title: roomId },
    doors: [{ at: [0, -3], to: { room: other }, label: `通往${other}` }],
  } as Scene3dBlockT;
}

const CTX: BlockContextValue = {
  ask: () => {},
  canAsk: false,
  patch: () => {},
  canPatch: false,
  streaming: false,
  surface: "chat",
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

async function mount(blocks: Scene3dBlockT[], opts: { strict?: boolean } = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const tree = (
    <BlockContextProvider value={CTX}>
      {blocks.map((b) => (
        <SceneCanvas key={b.id} block={b} />
      ))}
    </BlockContextProvider>
  );
  await act(async () => {
    root!.render(opts.strict ? <StrictMode>{tree}</StrictMode> : tree);
  });
  return host;
}

/** 点一个按钮（文本包含 needle 的第一个），走真实的 DOM 事件。 */
async function clickButton(el: HTMLElement, needle: string) {
  const btn = [...el.querySelectorAll("button")].find((b) =>
    (b.textContent ?? "").includes(needle),
  );
  expect(btn, `没找到含「${needle}」的按钮，实际有：${[...el.querySelectorAll("button")].map((b) => b.textContent).join(" / ")}`).toBeTruthy();
  await act(async () => {
    btn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

beforeEach(() => {
  _resetForTests();
  localStorage.clear();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

/* ---- 1. 两块互通：门实体化、只有一个视口 ---- */

test("两块世界块挂载后互相注册（门不会退回『还没生成』）", async () => {
  const el = await mount([roomBlock("living", "kitchen"), roomBlock("kitchen", "living")]);
  expect(hasRoom("chat", "house", "living")).toBe(true);
  expect(hasRoom("chat", "house", "kitchen")).toBe(true);
  // 只有玩家所在的那块渲染 3D 视口，另一块是卡片
  expect(el.querySelectorAll('[data-testid="viewport"]').length).toBe(1);
  expect(el.textContent).toContain("前往（当前在 living）");
  expect(el.textContent).not.toContain("还没生成");
});

/* ---- 2. 点卡片"前往"真的能换房间（travel 必须换快照引用）---- */

test("点『前往』切换房间：position 变化且视口跟着换（线上『点了没效果』）", async () => {
  const el = await mount([roomBlock("living", "kitchen"), roomBlock("kitchen", "living")]);
  await clickButton(el, "前往");
  expect(getWorld("chat", "house")?.position).toBe("kitchen");
  // UI 必须跟上：否则就是"position 换了、画面没动"
  expect(el.textContent).toContain("前往（当前在 kitchen）");
  expect(el.querySelectorAll('[data-testid="viewport"]').length).toBe(1);
});

/* ---- 3. StrictMode 双挂载：注册幂等，不能互相判冲突 ---- */

test("StrictMode 双挂载后两块仍然互通（owner 幂等）", async () => {
  const el = await mount([roomBlock("living", "kitchen"), roomBlock("kitchen", "living")], {
    strict: true,
  });
  expect(hasRoom("chat", "house", "living")).toBe(true);
  expect(hasRoom("chat", "house", "kitchen")).toBe(true);
  expect(el.querySelectorAll('[data-testid="viewport"]').length).toBe(1);
});

/* ---- 4. 同名块：后注册者接管，旧块留作历史 ---- */

test("同名房间块：后挂载的接管，旧块显示『已被取代』", async () => {
  const el = await mount([
    roomBlock("kitchen", "living", { id: "old" }),
    roomBlock("kitchen", "living", { id: "new" }),
  ]);
  expect(hasRoom("chat", "house", "kitchen")).toBe(true);
  // 只有一个视口：接管者；旧块降级成历史卡片
  expect(el.querySelectorAll('[data-testid="viewport"]').length).toBe(1);
  expect(el.textContent).toContain("已被取代");
});

/* ---- 5. 卸载一块：注册真的消失（门要退回虚掩）---- */

test("卸载房间块后注册消失（长对话折叠 → 门退回虚掩）", async () => {
  await mount([roomBlock("living", "kitchen"), roomBlock("kitchen", "living")]);
  expect(hasRoom("chat", "house", "kitchen")).toBe(true);
  await act(async () => root!.unmount());
  host?.remove();
  root = null;
  expect(hasRoom("chat", "house", "kitchen")).toBe(false);
  // 剩下的客厅块重挂后仍在（position 已持久化）
  const el = await mount([roomBlock("living", "kitchen")]);
  expect(hasRoom("chat", "house", "living")).toBe(true);
  // 把玩家挪到已经不存在的厨房：客厅变卡片，卡片上那扇门要退回"还没生成"
  // （注册表版本号订阅的直接验证——世界状态对象引用不变，靠它才重算）
  await act(async () => {
    travel("chat", "house", "kitchen");
  });
  expect(el.textContent).toContain("还没生成");
});
