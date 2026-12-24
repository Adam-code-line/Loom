// @vitest-environment jsdom
/**
 * 手动打开画板的**组件级**回归（docs/02-3D与世界块/画板方案.md §4.5）。
 *
 * 纯函数照不到的东西全在这条链上：输入栏按钮 → portal 浮层 → 草稿恢复 →
 * 「发给 AI」导出 → 图片进待发送区 → 用户点发送。尤其要锁住两条产品约定：
 *   1. 浮层「发给 AI」**不直接发消息**（图片只进输入框等确认）；
 *   2. 浮层挂在 body 上（.bar-surface 的 backdrop-filter 会把 fixed 困在底栏里）。
 *
 * Excalidraw 内核整块 mock 掉（jsdom 没有 canvas），本文件只验证接线与状态。
 * 渲染用 react-dom/client、交互用原生 dispatchEvent，沿用 world-session 的先例。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("@/components/render/WhiteboardCanvas", async () => {
  const React = await import("react");
  return {
    // 模拟"用户画了一个矩形"：挂载即回报一个元素，让「发给 AI」按钮可用。
    WhiteboardCanvas: ({
      initialElements,
      onChange,
    }: {
      initialElements?: unknown[];
      onChange?: (els: unknown[], state: Record<string, unknown>) => void;
    }) => {
      React.useEffect(() => {
        onChange?.([{ id: "r1" }], {});
      }, [onChange]);
      return React.createElement("div", {
        "data-testid": "canvas",
        "data-init": String(initialElements?.length ?? 0),
      });
    },
    exportWhiteboardPng: async () => ({
      mimeType: "image/png",
      dataUrl: "data:image/png;base64,QUJD",
    }),
  };
});

vi.mock("@/lib/mascot/store", () => ({ mascotSend: () => {} }));

// 「存为文档」按钮用到 next/navigation 的 useRouter（保存成功后跳文档页）；
// jsdom 里没有 App Router，给个最小替身即可。
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
}));

import { InputBar } from "../src/components/chat/InputBar";
import { WHITEBOARD_DRAFT_KEY } from "../src/lib/chat/whiteboard-scene";
import type { MessageImage } from "../src/lib/extensions/types";

// React 要求显式声明"这是 act 环境"，否则每次 act 都会往 stderr 打一条警告。
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let onSend: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  localStorage.clear();
  // 输入卡片里的模型选择器会拉 /api/models；jsdom 没有相对 URL 的 fetch，
  // 给一个最小目录（空供应商），避免用例打到真实网络。
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ json: async () => ({ providers: [] }) })),
  );
  onSend = vi.fn();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <InputBar
        isStreaming={false}
        onSend={onSend as (text: string, images?: MessageImage[]) => void}
        onStop={() => {}}
        onReset={() => {}}
      />,
    );
  });
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

function q<T extends Element = HTMLElement>(selector: string): T | null {
  return document.querySelector<T>(selector);
}

async function click(el: Element | null | undefined) {
  expect(el, `要点的元素不存在`).toBeTruthy();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function openOverlay() {
  await click(q('button[title="打开画板（画草图发给 AI）"]'));
}

test("输入栏有随时可开的画板按钮", () => {
  expect(q('button[title="打开画板（画草图发给 AI）"]')).toBeTruthy();
});

// 审美决策也要锁住：外层浅灰横条删掉后，别被以后某次"顺手加个容器"带回来。
test("输入栏是一体化 composer：无外层灰条，按钮与输入框同在一张卡片里", () => {
  expect(host?.querySelector(".bar-surface")).toBeNull();
  const composer = q('[data-testid="input-composer"]');
  expect(composer).toBeTruthy();
  expect(composer?.querySelector('button[title="打开画板（画草图发给 AI）"]')).toBeTruthy();
  expect(composer?.querySelector('button[title="清空当前对话"]')).toBeTruthy();
  expect(composer?.querySelector("textarea")).toBeTruthy();
  expect(composer?.textContent).toContain("发送");
});

test("点按钮打开浮层，且浮层挂在 body 上（不在输入栏 DOM 内）", async () => {
  await openOverlay();
  const dialog = q('[role="dialog"][aria-label="画板"]');
  expect(dialog).toBeTruthy();
  expect(dialog?.textContent).toContain("发给 AI");
  expect(host?.querySelector('[role="dialog"]')).toBeNull();
  expect(document.body.querySelector('[role="dialog"]')).toBeTruthy();
});

test("Esc 关闭浮层", async () => {
  await openOverlay();
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  expect(q('[role="dialog"]')).toBeNull();
});

test("点遮罩关闭浮层", async () => {
  await openOverlay();
  await click(q('button[aria-label="关闭画板"]'));
  expect(q('[role="dialog"]')).toBeNull();
});

test("「取消」关闭浮层", async () => {
  await openOverlay();
  const cancel = [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "取消",
  );
  await click(cancel);
  expect(q('[role="dialog"]')).toBeNull();
});

test("localStorage 草稿会恢复进画布", async () => {
  localStorage.setItem(WHITEBOARD_DRAFT_KEY, '[{"id":"old"}]');
  await openOverlay();
  expect(q('[data-testid="canvas"]')?.getAttribute("data-init")).toBe("1");
});

test("「清空画布」重挂载成空画板并清掉草稿", async () => {
  localStorage.setItem(WHITEBOARD_DRAFT_KEY, '[{"id":"old"}]');
  await openOverlay();
  const clear = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("清空画布"),
  );
  await click(clear);
  expect(q('[data-testid="canvas"]')?.getAttribute("data-init")).toBe("0");
  expect(localStorage.getItem(WHITEBOARD_DRAFT_KEY)).toBeNull();
});

test("「发给 AI」只把图片放进待发送区，不自动发送", async () => {
  await openOverlay();
  const send = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("发给 AI"),
  );
  await click(send);
  expect(q('[role="dialog"]')).toBeNull();
  // 图片在 composer 卡片内部的附件区，不再悬空在外层横条上。
  const composer = q('[data-testid="input-composer"]');
  expect(composer?.querySelector('img[alt="附件图 1"]')).toBeTruthy();
  expect(composer?.querySelector('button[aria-label="移除附件图 1"]')).toBeTruthy();
  // 附件只留缩略图：不再有「已附 N 张图片」这类张数文案。
  expect(composer?.textContent).not.toContain("已附");
  expect((q("textarea") as HTMLTextAreaElement).value).toContain("帮我看看我画的这个");
  expect(onSend).not.toHaveBeenCalled();
});

test("用户点「发送」才把图带进消息，并清掉待发送区", async () => {
  await openOverlay();
  const send = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("发给 AI"),
  );
  await click(send);
  const submit = [...(host?.querySelectorAll("button") ?? [])].find((b) =>
    b.textContent?.includes("发送"),
  );
  await click(submit);
  expect(onSend).toHaveBeenCalledTimes(1);
  const [text, images] = onSend.mock.calls[0] as [string, { dataUrl: string }[]];
  expect(text).toContain("帮我看看我画的这个");
  expect(images?.[0]?.dataUrl).toBe("data:image/png;base64,QUJD");
  expect(q('img[alt="附件图 1"]')).toBeNull();
});

// 布局契约（docs/05-对话与Agent/对话输入栏工具条方案.md §3）：输入区独占整行，工具条在它之后。
test("工具条位于输入区之后，且附件入口与发送都在工具条里", () => {
  const composer = q('[data-testid="input-composer"]');
  const ta = composer?.querySelector("textarea");
  const toolbar = composer?.querySelector('[data-testid="input-toolbar"]');
  expect(ta).toBeTruthy();
  expect(toolbar).toBeTruthy();
  expect(
    (ta!.compareDocumentPosition(toolbar!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  ).toBe(true);
  expect(toolbar?.querySelector('button[aria-label="添加图片或文件"]')).toBeTruthy();
  expect(toolbar?.querySelector('button[aria-label="打开画板（画草图发给 AI）"]')).toBeTruthy();
  expect(toolbar?.querySelector('button[aria-label="清空当前对话"]')).toBeTruthy();
  expect(toolbar?.querySelector('button[aria-label="发送"]')).toBeTruthy();
  // 视觉契约（对齐 Qoder）：输入区首屏即有呼吸感，工具条上方一条虚线分层。
  expect(toolbar?.className).toContain("border-dashed");
  expect(q("textarea")?.className).toContain("min-h-[64px]");
});

// 模型选择从顶栏搬进工具条（对齐 Qoder composer）：默认 Auto，且在发送按钮左侧。
test("模型选择器在工具条里、位于发送按钮左侧、默认显示 Auto", () => {
  const toolbar = q('[data-testid="input-toolbar"]');
  const model = toolbar?.querySelector('button[aria-label="选择模型"]');
  const send = toolbar?.querySelector('button[aria-label="发送"]');
  expect(model).toBeTruthy();
  expect(model?.textContent).toContain("Auto");
  expect(
    model && send
      ? (model.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      : false,
  ).toBe(true);
});

test("「存为文档」只在会话落库后出现", async () => {
  expect(q('button[aria-label="把整个会话存成一篇文档"]')).toBeNull();

  await act(async () => {
    root!.unmount();
  });
  root = createRoot(host!);
  await act(async () => {
    root!.render(
      <InputBar
        isStreaming={false}
        onSend={onSend as (text: string, images?: MessageImage[]) => void}
        onStop={() => {}}
        onReset={() => {}}
        conversationId="conv-1"
      />,
    );
  });
  expect(q('button[aria-label="把整个会话存成一篇文档"]')).toBeTruthy();
});
