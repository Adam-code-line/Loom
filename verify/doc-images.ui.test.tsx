// @vitest-environment jsdom
/**
 * 文档里「用户附图」的组件级回归：小缩略 → 点开原图 → Esc / 点遮罩关闭。
 *
 * 纯函数测不到两件事，在这里锁住：
 *   1. react-markdown 默认会清空 `data:` URL，必须靠 urlTransform 放行，
 *      否则缩略图的 src 是空串、文档里就是一排空框；
 *   2. 灯箱挂 body（portal），且分享页/文档页的引用块内的图也一样能点开。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";

import { Markdown } from "../src/lib/chat/markdown";

// React 要求显式声明 act 环境，否则每次 act 都往 stderr 打警告。
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const PNG = "data:image/png;base64,QUJD";
const JPG = "data:image/jpeg;base64,RAJTQ===";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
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

async function render(source: string) {
  await act(async () => {
    root!.render(<Markdown source={source} />);
  });
}

async function click(el: Element | null | undefined) {
  expect(el, "要点的元素不存在").toBeTruthy();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function thumbs(): HTMLButtonElement[] {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>('button[aria-label^="查看原图"]'),
  );
}

test("内联附图渲染成小缩略图，data URL 没有被 urlTransform 清空", async () => {
  await render(`![用户附图 1](${PNG})`);
  const buttons = thumbs();
  expect(buttons.length).toBe(1);
  expect(buttons[0].querySelector("img")?.getAttribute("src")).toBe(PNG);
  // 默认是小图（不是原尺寸大图）。
  expect(buttons[0].className).toContain("size-16");
});

test("点击缩略图打开灯箱看原图，Esc 关闭", async () => {
  await render(`![用户附图 1](${PNG})`);
  await click(thumbs()[0]);
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog).toBeTruthy();
  expect(dialog?.querySelector("img")?.getAttribute("src")).toBe(PNG);
  // 滚动锁由 Radix（react-remove-scroll）以 data-scroll-locked 标记 body，
  // jsdom 不计算样式表，所以断言这个属性而不是 inline overflow。
  expect(document.body.hasAttribute("data-scroll-locked")).toBe(true);

  await act(async () => {
    // Radix 在 document 上监听 Esc（事件从焦点元素冒泡上去）；
    // 直接打 window 不会向下传到 document。
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
});

test("点遮罩也能关闭灯箱", async () => {
  await render(`![用户附图 1](${PNG})`);
  await click(thumbs()[0]);
  expect(document.querySelector('[role="dialog"]')).toBeTruthy();
  const overlay = document.querySelector('[role="dialog"] button[aria-label="关闭图片预览"]');
  await click(overlay);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("多张图并排缩略，各点各的原图", async () => {
  const src = `> 帮我看看我画的这个：\n> ![用户附图 1](${PNG})\n> ![用户附图 2](${JPG})`;
  await render(src);
  const buttons = thumbs();
  expect(buttons.length).toBe(2);
  expect(buttons[0].querySelector("img")?.getAttribute("src")).toBe(PNG);
  expect(buttons[1].querySelector("img")?.getAttribute("src")).toBe(JPG);

  await click(buttons[1]);
  expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(JPG);
});

test("外链图片保持默认渲染，不被缩成小图", async () => {
  await render("![示意图](https://example.com/a.png)");
  expect(thumbs().length).toBe(0);
  expect(document.querySelector("img")?.getAttribute("src")).toBe(
    "https://example.com/a.png",
  );
});
